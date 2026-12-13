import assert from "node:assert/strict";
import { test } from "node:test";
import type { FilledField } from "../../browser/fill.ts";
import type { FormField } from "../../browser/match.ts";
import { parseFacts } from "../../store/facts.ts";
import { reviewedFields } from "./apply.ts";

function review(facts: string, boxes: Record<string, string>): Map<string, string | undefined> {
  const profile = parseFacts(facts);
  const labels = Object.keys(boxes);
  const fieldsAtFill: FormField[] = labels.map((label, index) => ({
    index, label, kind: "text", required: false, options: [],
  }));
  const report: FilledField[] = labels.map((label) => ({
    label, kind: "text", required: false, action: "filled", answerKey: null, note: "kept what the form already had", sensitive: false, ask: false,
  }));
  const shownAs = new Map(Object.entries(boxes));
  const { fields, values } = reviewedFields({ fieldsAtFill, shownAs }, report, profile);
  return new Map(fields.map((field) => [field.question, values.get(field)]));
}

test("reviewedFields holds back private pieces (standalone or in longer boxes) without blocking public answers", () => {
  const facts = `# My facts

## Contact
- Name: Mary Jane Watson
- Email: mary@example.com
- Location: Austin, TX

## Work: Engineer | Acme Pay | 2020 - 2024 | New York, NY
- Built payment services.

## Education: University of Texas at Austin | B.S. Computer Science | 2016 - 2020 | Austin, TX

## Private
- Visa: F-1 CPT at University of Texas at Austin
- Passport: US-9081726
- Alt ID: A88442211
- SSN: 123-45-6789
- Secret token: MY_PRIVATE_FACT_777
- Note: salary at Acme in New York is 1 dollar
- Took leave for a family matter.

## Private: form answers
- Home address: 999 Secret Example Lane, Austin, Texas 78701
- Gender: Prefer not to say
- Disability: I do not have a disability and have not had one in the past
- Country of citizenship: Brazil
`;

  const shown = review(facts, {
    // Hidden signature box carrying the user's own public name must not poison ordinary boxes:
    "Signature": "Mary Jane Watson",
    // Exact whole-word parts of private facts/answers:
    "Box Visa": "Visa",
    "Box F1": "F-1",
    "Box CPT": "CPT",
    "Box Punct": "(F-1)",
    "Box Passport Num": "9081726",
    "Box Alt ID Digits": "88442211",
    "Box SSN Tail": "6789",
    "Box SSN Head": "123",
    "Box Token Num": "777",
    "Box Street Num": "999",
    "Box Street Word": "Secret",
    "Box Street Phrase": "Secret Example",
    "Box Zip": "78701",
    "Box Family": "family",
    // Private pieces buried inside longer answers:
    "Box Long Visa": "my visa is F-1",
    "Box Long F1": "Status: F-1",
    "Box Long F1 Active": "F-1, active",
    "Box Long SSN": "Last 4: 6789",
    "Box Long SSN Head": "123 45",
    "Box Long Token": "ref 777",
    "Box Long Room": "Apt 999",
    "Box Long Street": "At Secret Example",
    "Box Long Passport": "ID 9081726",
    "Box Long Alt ID": "ID 88442211",
    // Ordinary public answers, labels, and common/short values that must NOT be falsely held back:
    "Box First Name": "Mary",
    "Box Middle Name": "Jane",
    "Box Email": "mary@example.com",
    "Box City": "Austin",
    "Box State": "Texas",
    "Box City State": "Austin, Texas",
    "Box Work City": "New York",
    "Box School": "University of Texas at Austin",
    "Box Short School": "University of Texas",
    "Box Short Employer": "Acme",
    "Box Long Public": "I studied at University of Texas in Austin",
    "Box Label Note": "Note",
    "Box Label Sentence": "See note below",
    "Box Common Word": "for",
    "Box Common Phrase": "for a",
    "Box Long Common": "for a while",
    "Box Common One": "One",
    "Box Common Past": "Past",
    "Box Plain Yes": "Yes",
    "Box Plain No": "No",
    "Box Short Two": "45",
    "Box Long Short Num": "45 days",
    "Box Short One": "1",
    "Box Substring": "Braz",
    "Box Long Partial Num": "code 908",
    "Box Plain Secret Word": "Prefer",
    "Box Long Plain Secret": "I prefer remote work",
  });

  // Signature itself stays hidden, while standalone and embedded private pieces are held back.
  for (const label of [
    "Signature",
    "Box Visa", "Box F1", "Box CPT", "Box Punct",
    "Box Passport Num", "Box Alt ID Digits", "Box SSN Tail", "Box SSN Head", "Box Token Num",
    "Box Street Num", "Box Street Word", "Box Street Phrase", "Box Zip", "Box Family",
    "Box Long Visa", "Box Long F1", "Box Long F1 Active", "Box Long SSN", "Box Long SSN Head",
    "Box Long Token", "Box Long Room", "Box Long Street", "Box Long Passport", "Box Long Alt ID",
  ]) {
    assert.equal(shown.get(label), undefined, `${label} should be held back`);
  }

  // Public answers (name/middle name, email, city/expanded state, work city, school/shortened school, employer),
  // generic fact labels, common words, plain yes/no, < 3 chars, and substrings stay visible.
  assert.equal(shown.get("Box First Name"), "Mary");
  assert.equal(shown.get("Box Middle Name"), "Jane");
  assert.equal(shown.get("Box Email"), "mary@example.com");
  assert.equal(shown.get("Box City"), "Austin");
  assert.equal(shown.get("Box State"), "Texas");
  assert.equal(shown.get("Box City State"), "Austin, Texas");
  assert.equal(shown.get("Box Work City"), "New York");
  assert.equal(shown.get("Box School"), "University of Texas at Austin");
  assert.equal(shown.get("Box Short School"), "University of Texas");
  assert.equal(shown.get("Box Short Employer"), "Acme");
  assert.equal(shown.get("Box Long Public"), "I studied at University of Texas in Austin");
  assert.equal(shown.get("Box Label Note"), "Note");
  assert.equal(shown.get("Box Label Sentence"), "See note below");
  assert.equal(shown.get("Box Common Word"), "for");
  assert.equal(shown.get("Box Common Phrase"), "for a");
  assert.equal(shown.get("Box Long Common"), "for a while");
  assert.equal(shown.get("Box Common One"), "One");
  assert.equal(shown.get("Box Common Past"), "Past");
  assert.equal(shown.get("Box Plain Yes"), "Yes");
  assert.equal(shown.get("Box Plain No"), "No");
  assert.equal(shown.get("Box Short Two"), "45");
  assert.equal(shown.get("Box Long Short Num"), "45 days");
  assert.equal(shown.get("Box Short One"), "1");
  assert.equal(shown.get("Box Substring"), "Braz");
  assert.equal(shown.get("Box Long Partial Num"), "code 908");
  assert.equal(shown.get("Box Plain Secret Word"), "Prefer");
  assert.equal(shown.get("Box Long Plain Secret"), "I prefer remote work");
});

test("reviewedFields keeps secrets before colons in answers, readbacks and facts, and handles apostrophes in public names", () => {
  const facts = `# My facts

## Contact
- Name: Test Candidate
- Email: test@example.com
- Location: Austin, TX

## Work: Engineer | O'Reilly Media | 2021 - 2024 | Boston, MA
- Built tools.

## Education: St. Mary's University | B.S. Computer Science | 2017 - 2021 | Austin, TX

## Private
- F-1 CPT: expires June 2027
- Passport US-7766554: expires 2030
- 987-65-4321: backup SSN
- Note: left O'Reilly Media after St. Mary's University

## Private: form answers
- Home address: 999 Secret Lane: Apt 4B, Austin, TX 78701
`;

  const shown = review(facts, {
    "Work authorization status": "9081726: pending approval",
    "Box Addr Num": "999",
    "Box Addr Apt": "Apt 999",
    "Box Addr Word": "Secret",
    "Box Addr Near": "near Secret Lane",
    "Box Hidden Num": "9081726",
    "Box Hidden ID": "ID 9081726",
    "Box Fact F1": "F-1",
    "Box Fact Long F1": "Status: F-1",
    "Box Fact Pass": "7766554",
    "Box Fact Long Pass": "ID 7766554",
    "Box Fact SSN": "4321",
    "Box Fact Long SSN": "Last 4: 4321",
    "Box Fact Full SSN": "SSN 987-65-4321",
    "Box Employer Short": "O'Reilly",
    "Box School Short": "St. Mary's",
  });

  for (const label of [
    "Work authorization status",
    "Box Addr Num", "Box Addr Apt", "Box Addr Word", "Box Addr Near",
    "Box Hidden Num", "Box Hidden ID",
    "Box Fact F1", "Box Fact Long F1",
    "Box Fact Pass", "Box Fact Long Pass",
    "Box Fact SSN", "Box Fact Long SSN", "Box Fact Full SSN",
  ]) {
    assert.equal(shown.get(label), undefined, `${label} should be held back`);
  }
  assert.equal(shown.get("Box Employer Short"), "O'Reilly");
  assert.equal(shown.get("Box School Short"), "St. Mary's");
});
