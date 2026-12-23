/**
 * Plays one phone call, from hello to goodbye, and writes down everything that happened.
 *
 * On a real line Retell carries the voice. Here a second model plays the caller, both sides speak with
 * free voices, and Whisper listens to telephone-quality sound. n8n gets the same requests Retell sends.
 *
 *   node demo/call.ts burst-pipe          with sound, into out/burst-pipe
 *   node demo/call.ts price-asker --text  the same call as text only
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { afterCall, COMPANY, greeting, isWebhook, lineFor, promptFor, seen, toolsForModel, useTool, type Call } from "./desk.ts";
import { ask, type Message } from "./model.ts";

export type Step =
  | { kind: "say"; who: "agent" | "caller"; text: string; heard?: string; sound?: string; seconds?: number }
  | { kind: "tool"; name: string; args: any; result: any; ms: number };

export async function playCall(which: string, options: { sound: boolean }) {
  const caller = JSON.parse(await readFile(new URL(`callers/${which}.json`, import.meta.url), "utf8"));
  const out = `out/${which}`;
  await mkdir(out, { recursive: true });
  const voice = options.sound ? await import("./voice.ts") : null;

  const call: Call = { call_id: `call_${Date.now().toString(36)}`, from_number: caller.from, to_number: "+14045550100", start_timestamp: Date.now() };
  const steps: Step[] = [];
  const agent: Message[] = [{ role: "system", content: promptFor(caller.from, new Date()) }];
  const person: Message[] = [{ role: "system", content: `You play a person on the phone. ${caller.card}\nSay only what this person would say next: one short spoken sentence, 14 words at most. Answer what you were asked and no more. When you have said goodbye, or were told you are being put through, reply with exactly [hangs up].` }];
  let over = false;

  async function say(who: "agent" | "caller", text: string) {
    const step: Step = { kind: "say", who, text };
    if (voice) {
      step.sound = `${String(steps.length).padStart(2, "0")}-${who}.wav`;
      step.seconds = await voice.speak(text, who === "agent" ? "af_heart" : caller.voice, `${out}/${step.sound}`);
      if (who === "caller") {
        await voice.overThePhone(`${out}/${step.sound}`, `${out}/line.wav`);
        step.heard = await voice.listen(`${out}/line.wav`, `A call to ${COMPANY} in Atlanta.`);
      }
    }
    steps.push(step);
    console.log(`${who === "agent" ? "Robin " : "Caller"} ${text}${step.heard && step.heard !== text ? `\n       heard: ${step.heard}` : ""}`);
    return step.heard ?? text;
  }

  async function use(name: string, args: any) {
    if (name === "end_call") return (over = true), { result: { ended: true }, ms: 0 };
    if (name === "transfer_call") return caller.on_call_answers ? ((over = true), { result: { connected: true }, ms: 6000 }) : { result: { connected: false, reason: "Nobody picked up after 20 seconds." }, ms: 20000 };
    if (isWebhook(name)) return useTool(name, args, call);
    return { result: { error: `There is no tool called ${name}` }, ms: 0 };
  }

  agent.push({ role: "assistant", content: greeting });
  person.push({ role: "user", content: await say("agent", greeting) });

  for (let turn = 0; turn < 14 && !over; turn++) {
    const line = (await ask(person)).content?.trim() ?? "[hangs up]";
    if (/hangs up/i.test(line)) break;
    person.push({ role: "assistant", content: line });
    agent.push({ role: "user", content: await say("caller", line) });

    let spoken = "";
    for (let round = 0; round < 8 && !over; round++) {
      const reply = await ask(agent, { tools: toolsForModel });
      agent.push(reply);
      if (reply.content?.trim()) spoken += ` ${await say("agent", reply.content.trim())}`;
      if (!reply.tool_calls?.length) break;
      for (const { id, function: fn } of reply.tool_calls) {
        const args = JSON.parse(fn.arguments || "{}");
        const line = lineFor(fn.name);
        if (line && !reply.content?.trim()) await say("agent", (await ask([{ role: "user", content: `The caller just said: "${agent.findLast((m) => m.role === "user")?.content}"\n${line}\nReply with that one sentence only.` }])).content!.trim());
        const { result, ms } = await use(fn.name, args);
        steps.push({ kind: "tool", name: fn.name, args, result, ms });
        console.log(`  > ${fn.name} ${JSON.stringify(args)}\n    ${JSON.stringify(result)} (${ms} ms)`);
        agent.push({ role: "tool", tool_call_id: id, content: JSON.stringify(result) });
      }
    }
    person.push({ role: "user", content: spoken.trim() || "(silence)" });
  }

  const transcript = steps.flatMap((s) => (s.kind === "say" ? [`${s.who === "agent" ? "Agent" : "User"}: ${s.heard ?? s.text}`] : [])).join("\n");
  const did = steps.flatMap((s) => (s.kind === "tool" ? [`${s.name}: ${JSON.stringify(s.result)}`] : [])).join("\n");
  const analysis = JSON.parse((await ask([{ role: "user", content: `Read this call to ${COMPANY} and answer in JSON with the keys summary (one or two plain sentences for the owner), name, address, problem (under 8 words), urgency (urgent or normal) and outcome (under 8 words).\n\n${transcript}\n\nWhat the tools answered:\n${did}` }], { json: true })).content ?? "{}");
  const { summary, ...about } = analysis;
  const ended = { ...call, end_timestamp: Date.now(), call_status: "ended", disconnection_reason: over ? "agent_hangup" : "user_hangup", transcript, call_analysis: { call_summary: summary, call_successful: true, user_sentiment: "Neutral", custom_analysis_data: about } };
  await afterCall(ended);
  for (let i = 0; i < 40 && !(await seen()).some((s) => s.kind === "agency" && s.data.call_id === call.call_id); i++) await new Promise((done) => setTimeout(done, 150));

  const record = { which, title: caller.title, from: caller.from, started: new Date(call.start_timestamp).toISOString(), steps, analysis, seen: await seen() };
  await writeFile(`${out}/call.json`, JSON.stringify(record, null, 2));
  return record;
}

if (import.meta.main) {
  const which = process.argv[2] ?? "burst-pipe";
  await fetch("http://localhost:4600/reset", { method: "POST" });
  const { seen: after } = await playCall(which, { sound: !process.argv.includes("--text") });
  for (const { kind, data } of after) console.log(kind === "text" ? `\nText to ${data.to}: ${data.body}` : `\n${kind}: ${JSON.stringify(data)}`);
}
