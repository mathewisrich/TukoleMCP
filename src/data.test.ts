import assert from "node:assert/strict";
import { test } from "node:test";
import { DATA } from "./data.ts";
import { checkRewrite } from "./resume/fact-check.ts";
import { Vocabulary } from "./resume/vocabulary.ts";

test("a tool named in a resume line is named as itself, not as the group of work it belongs to", async () => {
  const vocabulary = await Vocabulary.load(DATA.skillsFile);
  for (const [line, name] of [["Moved billing events onto Kafka", "Kafka"], ["Fed jobs through RabbitMQ", "RabbitMQ"], ["Read orders from SQS", "SQS"]] as const) {
    assert.ok(vocabulary.names(line).includes(name), line);
    assert.ok(!vocabulary.names(line).includes("Queues"), line);
  }
  // The user's facts say they built a job queue; a reworded line that brings in Kafka adds a tool they never named.
  const check = checkRewrite("Built a job queue on Kafka for billing events", { source: "Built a job queue for billing events", entryContext: "Built a job queue for billing events", vocabulary });
  assert.deepEqual(check, { ok: false, reason: 'adds the skill "Kafka"' });
});
