import assert from "node:assert/strict";
import { test } from "node:test";
import { Vocabulary } from "./vocabulary.ts";

const vocab = new Vocabulary({
  languages: { TypeScript: ["typescript", "ts"], Go: ["go", "golang"], "C++": ["c++", "cpp"], Java: ["java"] },
  data: { PostgreSQL: ["postgresql", "postgres"], "Row-level security": ["row-level security", "rls"] },
  ai: { RAG: ["rag"], "AI agents": ["agent", "agents"] },
});

test("finds skills by any of the ways they are written", () => {
  assert.deepEqual(vocab.names("Built with TS and Postgres, enforcing RLS."), ["TypeScript", "PostgreSQL", "Row-level security"]);
  assert.deepEqual(vocab.names("Experience with Golang or C++"), ["Go", "C++"]);
});

test("matches whole words only", () => {
  assert.deepEqual(vocab.names("We go to Google and store garage data"), ["Go"]);
  assert.deepEqual(vocab.names("JavaScript developers and storage engineers"), []);
  assert.deepEqual(vocab.names("drag and drop"), []);
});

test("each skill is reported once, with its area", () => {
  assert.deepEqual(vocab.extract("agents, agent, AGENTS"), [{ name: "AI agents", area: "ai" }]);
});
