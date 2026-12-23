/** One request to any chat model that speaks the OpenAI format. Waits when the free tier says "too fast". */
export type Message = { role: "system" | "user" | "assistant" | "tool"; content: string | null; tool_calls?: ToolCall[]; tool_call_id?: string };
export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

const url = process.env.MODEL_URL ?? "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const name = process.env.MODEL_NAME ?? "gemini-3.5-flash-lite";
const key = process.env.MODEL_API_KEY ?? process.env.GEMINI_API_KEY;

export async function ask(messages: Message[], options: { tools?: unknown[]; json?: boolean } = {}): Promise<Message> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: name, temperature: 0.2, messages, ...(options.tools && { tools: options.tools }), ...(options.json && { response_format: { type: "json_object" } }) }),
    });
    if (response.ok) return ((await response.json()) as any).choices[0].message;
    const problem = await response.text();
    if (attempt === 5 || ![429, 500, 503].includes(response.status)) throw new Error(`The model said ${response.status}: ${problem.slice(0, 300)}`);
    await new Promise((done) => setTimeout(done, attempt * 6000));
  }
}
