/** The agent's side of the line: its prompt, its tools, and how a tool call reaches n8n. */
import { readFileSync } from "node:fs";

const N8N = process.env.N8N_URL ?? "http://localhost:5679";
export const WORLD = "http://localhost:4600";
export const COMPANY = "Peachtree Plumbing";
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

export type Call = { call_id: string; from_number: string; to_number: string; start_timestamp: number };

const { begin_message, general_tools } = JSON.parse(read("../agent/tools.json")) as { begin_message: string; general_tools: any[] };
export const greeting = begin_message.replace("{{company}}", COMPANY);

export function promptFor(from: string, now: Date): string {
  const time = now.toLocaleString("en-US", { timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
  const calendar = Array.from({ length: 14 }, (_, i) => new Date(now.getTime() + i * 86_400_000).toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "long", year: "numeric", month: "long", day: "numeric" }) + (i ? "" : " (Today)")).join("\n");
  return read("../agent/prompt.md")
    .replace("{{company}}", COMPANY)
    .replace("{{current_time_America/New_York}}", time)
    .replace("{{current_calendar_America/New_York}}", calendar)
    .replace("{{user_number}}", from);
}

/** The same tools, described the way chat models want them. */
export const toolsForModel = general_tools.map(({ name, description, parameters }) => ({
  type: "function",
  function: { name, description, parameters: parameters ?? (name === "transfer_call" ? { type: "object", properties: { phone: { type: "string" } }, required: ["phone"] } : { type: "object", properties: {} }) },
}));

/** What Retell has the agent say while a tool is running, for the tools that take a while. */
export const lineFor = (name: string): string | undefined => general_tools.find((tool) => tool.name === name && tool.speak_during_execution)?.execution_message_description;

export const isWebhook = (name: string) => general_tools.some((tool) => tool.name === name && tool.type === "custom");

/** Sends a tool call to n8n exactly as Retell does: the function's name, the call, and the arguments. */
export async function useTool(name: string, args: unknown, call: Call): Promise<{ status: number; result: any; ms: number }> {
  const tool = general_tools.find((one) => one.name === name);
  if (!tool?.url) throw new Error(`There is no webhook for ${name}`);
  const began = performance.now();
  const response = await post(new URL(tool.url).pathname, { name, call: { ...call, call_type: "phone_call", direction: "inbound", call_status: "ongoing" }, args });
  return { status: response.status, result: await response.json().catch(() => null), ms: Math.round(performance.now() - began) };
}

/** What Retell sends once it has read the whole call. */
export const afterCall = (call: Call & Record<string, unknown>, event = "call_analyzed") => post("/webhook/front-desk/after-the-call", { event, call });

/** What Twilio sends when a call to the shop's own phone ends. */
export const twilioStatus = (fields: Record<string, string>) =>
  fetch(`${N8N}/webhook/front-desk/missed-call`, { method: "POST", headers: { authorization: `Basic ${btoa("twilio:demo-key")}` }, body: new URLSearchParams(fields) });

export const post = (path: string, body: unknown, key = "demo-key") =>
  fetch(N8N + path, { method: "POST", headers: { "content-type": "application/json", "x-front-desk-key": key }, body: JSON.stringify(body) });

export const seen = async () => (await (await fetch(`${WORLD}/seen`)).json()) as { at: number; kind: string; data: any }[];
