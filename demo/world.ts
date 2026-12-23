/**
 * Everything the workflows reach outside n8n, in one small server: the schedule, Twilio's message
 * API, the call log and the agency's own webhook. It keeps what it receives, so the demo can show it
 * and the tests can check it.
 */
import { createServer, type IncomingMessage } from "node:http";
import { pathToFileURL } from "node:url";

export type Seen = { at: number; kind: "text" | "visit" | "customer" | "callback" | "sheet" | "agency"; data: Record<string, any> };

const HOUR = 3_600_000;

export function createWorld() {
  const seen: Seen[] = [];
  const customers: Record<string, any>[] = [{ id: "cus_1", name: "Dana Whitfield", phone: "+14045550123", address: "88 Lake Ave NE, Atlanta" }];
  const taken = new Set<string>();
  const visits = new Map<string, Record<string, any>>();
  let failNextText = 0;
  let down = "";

  /** Two-hour visits at 8, 10, 1 and 3 on weekdays, New York time, starting tomorrow or on the day asked for. */
  function openings(count: number, from = "") {
    const found: { id: string; start: string; end: string }[] = [];
    for (let i = 1; i < 15 && found.length < count; i++) {
      const date = new Date(Date.now() + i * 24 * HOUR);
      const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short" }).format(date);
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(date);
      if (weekday === "Sat" || weekday === "Sun" || day < from) continue;
      for (const hour of [8, 10, 13, 15]) {
        const start = atNewYork(date, hour);
        const id = `op_${start.toISOString().slice(0, 13).replace(/\D/g, "")}`;
        if (!taken.has(id) && found.length < count) found.push({ id, start: start.toISOString(), end: new Date(start.getTime() + 2 * HOUR).toISOString() });
      }
    }
    return found;
  }

  const see = (kind: Seen["kind"], data: Record<string, any>) => (seen.push({ at: Date.now(), kind, data }), data);

  async function handle(method: string, path: string, query: URLSearchParams, body: any): Promise<[number, unknown]> {
    const route = `${method} ${path}`;
    if (down && path.startsWith(down)) return [503, { error: "Service unavailable" }];
    if (route === "GET /schedule/openings") return [200, { openings: openings(Number(query.get("count") ?? 3), query.get("from") ?? "") }];
    if (route === "POST /schedule/customers") {
      const known = customers.find((c) => c.phone === body.phone);
      if (known) return [200, { ...known, existing: true }];
      const added = { id: `cus_${customers.length + 1}`, name: body.name, phone: body.phone, address: body.address };
      customers.push(added);
      return [201, { ...see("customer", added), existing: false }];
    }
    if (method === "PUT" && path.startsWith("/schedule/visits/")) {
      // One call makes one visit. Asking for the same time again changes nothing, another time moves the visit.
      const call_id = path.slice("/schedule/visits/".length);
      const booked = visits.get(call_id);
      if (booked?.opening_id === body.opening_id) return [200, { ...booked, repeated: true }];
      const slot = openings(60).find((o) => o.id === body.opening_id);
      if (!slot) return [409, { error: "That time is no longer open." }];
      if (booked) taken.delete(booked.opening_id);
      taken.add(slot.id);
      const visit = { ...body, call_id, id: booked?.id ?? `V-${1041 + visits.size}`, start: slot.start, end: slot.end };
      visits.set(call_id, visit);
      return [booked ? 200 : 201, see("visit", visit)];
    }
    if (route === "POST /schedule/callbacks") return [201, see("callback", { id: `CB-${seen.length + 1}`, ...body })];
    if (method === "POST" && /^\/2010-04-01\/Accounts\/[^/]+\/Messages\.json$/.test(path)) {
      if (failNextText > 0) return failNextText--, [500, { code: 20500, message: "Internal Server Error" }];
      if (!body.To || !body.Body) return [400, { code: 21604, message: "A 'To' phone number is required." }];
      return [201, { sid: `SM${seen.length}`, status: "queued", ...see("text", { to: body.To, from: body.From, body: body.Body }) }];
    }
    if (route === "POST /sheet") return [200, see("sheet", body)];
    if (route === "POST /agency") return [200, see("agency", body)];
    if (route === "GET /seen") return [200, seen];
    if (route === "POST /reset") return (seen.length = 0), taken.clear(), visits.clear(), (customers.length = 1), (failNextText = Number(body.failNextText ?? 0)), (down = body.down ?? ""), [200, { ok: true }];
    return [404, { error: "not found" }];
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://world");
    const [status, body] = await handle(request.method ?? "GET", url.pathname, url.searchParams, await readBody(request)).catch((error) => [500, { error: String(error) }] as [number, unknown]);
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  return {
    listen: (port: number) => new Promise<void>((done, fail) => server.once("error", fail).listen(port, "0.0.0.0", done)),
    close: () => new Promise((done) => server.close(done)),
  };
}

/** The moment it is `hour` o'clock in New York on the day of `date`. */
function atNewYork(date: Date, hour: number): Date {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(date);
  const guess = new Date(`${day}T${String(hour).padStart(2, "0")}:00:00Z`);
  const shown = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", hourCycle: "h23" }).format(guess));
  return new Date(guess.getTime() + ((hour - shown + 24) % 24) * HOUR);
}

async function readBody(request: IncomingMessage): Promise<any> {
  const text = Buffer.concat(await Array.fromAsync(request)).toString("utf8");
  if (!text) return {};
  return request.headers["content-type"]?.includes("json") ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await createWorld().listen(4600);
  console.log("The stand-in schedule and phone company listen on http://localhost:4600");
}
