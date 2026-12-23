/** The workflows, run in a real n8n. Start it first with: npm run up */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { afterCall, post, seen, twilioStatus, useTool, WORLD, type Call } from "../demo/desk.ts";
import { createWorld } from "../demo/world.ts";

const world = createWorld();
// If demo/world.ts is already running, use that one.
before(() => world.listen(4600).catch((error) => { if (error.code !== "EADDRINUSE") throw error; }));
after(() => world.close());
beforeEach(() => reset());

const reset = (body: object = {}) => fetch(`${WORLD}/reset`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const call = (id = "call_1"): Call => ({ call_id: id, from_number: "+14045550177", to_number: "+14045550100", start_timestamp: Date.UTC(2026, 11, 23, 2, 8) });
const marcus = { name: "Marcus Reed", address: "214 Ansley Street, Atlanta", problem: "burst pipe under kitchen sink" };

/** Texts go out after the agent has its answer, so give them a moment. */
async function wait(kind: string, count = 1) {
  for (let i = 0; i < 100; i++) {
    const found = (await seen()).filter((s) => s.kind === kind).map((s) => s.data);
    if (found.length >= count) return found;
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.fail(`expected ${count} of ${kind}, saw ${JSON.stringify(await seen())}`);
}
const firstOpening = async () => (await useTool("find_openings", {}, call())).result.openings[0];

test("openings come back in words the agent can read out", async () => {
  const { status, result } = await useTool("find_openings", {}, call());
  assert.equal(status, 200);
  assert.equal(result.openings.length, 3);
  for (const { say } of result.openings) assert.match(say, /^(tomorrow, )?\w+day, \w+ \d+, between (\d+ and \d+ [AP]M|10 AM and 12 PM)$/);
});

test("a caller who asks for another day hears times from that day on", async () => {
  const newYork = (days: number, format: Intl.DateTimeFormatOptions, locale = "en-US") => new Intl.DateTimeFormat(locale, { timeZone: "America/New_York", ...format }).format(Date.now() + days * 86_400_000);
  let days = 5;
  while (newYork(days, { weekday: "short" }).startsWith("S")) days++;
  const later = (await useTool("find_openings", { from_day: newYork(days, {}, "en-CA") }, call())).result;
  assert.ok(later.openings[0].say.startsWith(newYork(days, { weekday: "long", month: "long", day: "numeric" })), later.openings[0].say);

  // Something that is not a date is ignored, and the next free times come back.
  const vague = (await useTool("find_openings", { from_day: "Thursday" }, call())).result;
  assert.deepEqual(vague, (await useTool("find_openings", {}, call())).result);
});

test("a booking lands in the schedule, and the customer and the owner get a text", async () => {
  const opening = await firstOpening();
  const { result } = await useTool("book_visit", { ...marcus, opening_id: opening.opening_id, urgency: "urgent" }, call());
  assert.equal(result.booked, true);
  assert.match(result.when, /^\w{3} \w{3} \d+, \d+ to \d+ [AP]M$/);

  const [visit] = await wait("visit");
  assert.equal(visit.opening_id, opening.opening_id);
  const texts = await wait("text", 2);
  const customer = texts.find((t) => t.to === "+14045550177");
  const owner = texts.find((t) => t.to === "+14045550160");
  assert.match(customer.body, new RegExp(`booked for ${result.when} at 214 Ansley Street`));
  assert.match(owner.body, /^URGENT, .*Marcus Reed.*burst pipe/);
});

test("nothing is booked without a real name and an address", async () => {
  const { opening_id } = await firstOpening();
  for (const wrong of [{ name: "Caller" }, { name: "" }, { address: "Atlanta" }]) {
    const { result } = await useTool("book_visit", { ...marcus, ...wrong, opening_id, urgency: "normal" }, call());
    assert.equal(result.booked, false);
    assert.match(result.reason, /Ask for the full name and the address/);
  }
  assert.equal((await seen()).length, 0);
});

test("two callers cannot get the same time", async () => {
  const { opening_id } = await firstOpening();
  const book = (id: string) => useTool("book_visit", { ...marcus, opening_id, urgency: "normal" }, call(id));
  assert.equal((await book("call_1")).result.booked, true);
  const second = (await book("call_2")).result;
  assert.equal(second.booked, false);
  assert.match(second.reason, /just taken/);
  assert.equal((await wait("text", 2)).length, 2);
  assert.equal((await wait("visit")).length, 1);
});

test("an agent that books twice in one call makes one visit and sends its texts once", async () => {
  const { opening_id } = await firstOpening();
  const book = () => useTool("book_visit", { ...marcus, opening_id, urgency: "normal" }, call());
  const [first, again] = [await book(), await book()];
  assert.deepEqual(again.result, first.result);
  assert.equal((await wait("visit")).length, 1);
  await wait("text", 2);
  await new Promise((done) => setTimeout(done, 700));
  assert.equal((await wait("text", 2)).length, 2);
});

test("a caller who changes the time ends up with one visit, at the new time", async () => {
  const [first, second] = (await useTool("find_openings", {}, call())).result.openings;
  const book = (opening_id: string) => useTool("book_visit", { ...marcus, opening_id, urgency: "normal" }, call());
  const before = (await book(first.opening_id)).result;
  const after = (await book(second.opening_id)).result;
  assert.equal(after.visit, before.visit);
  assert.notEqual(after.when, before.when);
  await wait("text", 4);
  const open = (await useTool("find_openings", {}, call())).result.openings.map((o: any) => o.opening_id);
  assert.ok(open.includes(first.opening_id), "the first time is free again");
  assert.ok(!open.includes(second.opening_id), "the new time is taken");
});

test("a caller who is already a customer is not added again", async () => {
  const { opening_id } = await firstOpening();
  await useTool("book_visit", { name: "Dana", address: "88 Lake Ave NE", problem: "dripping tap", phone: "+14045550123", opening_id, urgency: "normal" }, call());
  const [visit] = await wait("visit");
  assert.equal(visit.customer_id, "cus_1");
  assert.equal((await wait("text", 2)).length, 2);
  assert.equal((await seen()).some((s) => s.kind === "customer"), false);
});

test("in an emergency the agent gets the number and the plumber gets the details", async () => {
  const { result } = await useTool("who_is_on_call", marcus, call());
  assert.match(result.phone, /^\+1404555014[12]$/);
  const [text] = await wait("text");
  assert.equal(text.to, result.phone);
  assert.match(text.body, /emergency call.*burst pipe.*Marcus Reed, 214 Ansley Street, Atlanta, \+14045550177$/);
});

test("an emergency without a name still reaches people, with the number to ring", async () => {
  await useTool("who_is_on_call", { problem: "sewage inside" }, call());
  assert.match((await wait("text"))[0].body, /sewage inside\. \+14045550177$/);
  await useTool("urgent_callback", { problem: "sewage inside" }, call());
  for (const { body } of (await wait("text", 3)).slice(1)) assert.match(body, /CALL BACK NOW\. \+14045550177\. sewage inside\./);
});

test("when nobody picks up, the callback is saved and two people are told", async () => {
  const { result } = await useTool("urgent_callback", marcus, call());
  assert.equal(result.saved, true);
  assert.equal((await wait("callback"))[0].phone, "+14045550177");
  const texts = await wait("text", 2);
  assert.deepEqual(texts.map((t) => t.to).sort(), ["+14045550141", "+14045550160"]);
  for (const { body } of texts) assert.match(body, /CALL BACK NOW\. Marcus Reed, \+14045550177/);
});

const analyzed = { ...call(), end_timestamp: Date.UTC(2026, 11, 23, 2, 9, 5), call_analysis: { call_summary: "Burst pipe, visit booked.", custom_analysis_data: { name: "Marcus Reed", urgency: "urgent", outcome: "booked" } } };

test("after the call the summary reaches the owner, the log and the agency", async () => {
  assert.equal((await afterCall(analyzed)).status, 200);
  const [row] = await wait("sheet");
  assert.deepEqual([row.started, row.seconds, row.name, row.outcome], ["2026-12-22 9:08 PM", 65, "Marcus Reed", "booked"]);
  assert.deepEqual((await wait("agency"))[0], row);
  assert.match((await wait("text"))[0].body, /9:08 PM, 65 s: Burst pipe, visit booked\./);
});

test("the earlier events about the same call send nothing", async () => {
  await afterCall(call(), "call_started");
  await afterCall(analyzed, "call_ended");
  await afterCall({ ...analyzed, call_id: "call_last" });
  await wait("agency");
  assert.deepEqual((await seen()).filter((s) => s.kind === "agency").map((s) => s.data.call_id), ["call_last"]);
});

test("a missed call gets one text back", async () => {
  await twilioStatus({ CallSid: "CA1", CallStatus: "completed", From: "+14045550150" });
  await twilioStatus({ CallSid: "CA2", CallStatus: "no-answer", From: "anonymous" });
  await twilioStatus({ CallSid: "CA3", CallStatus: "no-answer", From: "+14045550151" });
  await wait("sheet");
  const texts = (await seen()).filter((s) => s.kind === "text").map((s) => s.data);
  assert.deepEqual(texts.map((t) => t.to), ["+14045550151"]);
  assert.match(texts[0].body, /sorry we missed your call.*STOP to opt out/);
});

test("a text that fails once is sent again", async () => {
  await reset({ failNextText: 1 });
  await twilioStatus({ CallSid: "CA4", CallStatus: "busy", From: "+14045550152" });
  assert.equal((await wait("text"))[0].to, "+14045550152");
});

test("when the schedule is down, nothing is promised and somebody is told", async () => {
  const { opening_id } = await firstOpening();
  await reset({ down: "/schedule" });
  const times = (await useTool("find_openings", {}, call())).result;
  assert.deepEqual(times.openings, []);
  assert.match(times.reason, /not answering.*urgent_callback/);
  const booking = (await useTool("book_visit", { ...marcus, opening_id, urgency: "urgent" }, call())).result;
  assert.equal(booking.booked, false);
  assert.match(booking.reason, /not answering/);

  const alerts = await wait("text", 2);
  assert.deepEqual(alerts.map((a) => a.to), ["+14045550190", "+14045550190"]);
  assert.match(alerts[0].body, /"Front desk: find openings" failed .*The schedule is not answering \(503/);
});

test("when the schedule is down, an urgent call back still reaches the plumber and the owner", async () => {
  await reset({ down: "/schedule" });
  const { result } = await useTool("urgent_callback", marcus, call());
  assert.deepEqual(result, { saved: false, plumber_and_owner_told: true });
  const texts = await wait("text", 3);
  assert.deepEqual(texts.map((t) => t.to).sort(), ["+14045550141", "+14045550160", "+14045550190"]);
});

test("a request without the key is turned away", async () => {
  for (const path of ["find-openings", "book-visit", "who-is-on-call", "urgent-callback", "after-the-call"]) {
    assert.equal((await post(`/webhook/front-desk/${path}`, { args: {}, call: call() }, "wrong")).status, 403, path);
  }
  assert.equal((await seen()).length, 0);
});
