import assert from "node:assert/strict";
import { test } from "node:test";
import { approveWhenReady, askEveryMs, type Clock } from "../actions/approve-pr/main.ts";
import { BotAnswer } from "../lib/bot.ts";

function fakeClock(): Clock & { slept: number[] } {
  let now = 0;
  const slept: number[] = [];
  return { slept, now: () => now, sleep: async (ms) => { slept.push(ms); now += ms; } };
}

const waiting = new BotAnswer(409, { approved: false, message: "waiting on zizmor / zizmor", pending: ["zizmor / zizmor"] });

function answers(...replies: (unknown | Error)[]): () => Promise<unknown> {
  return async () => {
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return next;
  };
}

test("approveWhenReady returns the approval, and a merge where pulumi-bot made one", async () => {
  assert.deepEqual(await approveWhenReady(answers({ approved: true }), 0, fakeClock()), { merged: false });
  assert.deepEqual(await approveWhenReady(answers({ approved: true, merged: true, mergeCommit: "m1" }), 0, fakeClock()), { merged: true, mergeCommit: "m1" });
});

test("approveWhenReady asks again while checks are still to finish", async () => {
  const clock = fakeClock();
  const approved = await approveWhenReady(answers(waiting, waiting, { approved: true, merged: true, mergeCommit: "m1" }), 60_000, clock);
  assert.deepEqual(approved, { merged: true, mergeCommit: "m1" });
  assert.deepEqual(clock.slept, [askEveryMs, askEveryMs]);
});

test("approveWhenReady gives up once the wait is spent, naming what it waited on", async () => {
  const clock = fakeClock();
  const ask = async () => { throw waiting; };
  await assert.rejects(approveWhenReady(ask, 60_000, clock), /waiting on zizmor \/ zizmor; gave up after 1 minutes/);
  assert.equal(clock.slept.length, 4);
});

test("approveWhenReady asks once with no wait, and fails at once on a refusal", async () => {
  const clock = fakeClock();
  await assert.rejects(approveWhenReady(answers(waiting), 0, clock), /gave up/);
  await assert.rejects(approveWhenReady(answers(new BotAnswer(422, { message: "required checks failed: lint" })), 60_000, clock), /answered 422: required checks failed: lint/);
  assert.deepEqual(clock.slept, []);
});
