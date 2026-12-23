/** Speech for the demo: free voices that run on this computer, sent through a telephone's worth of sound quality, and Whisper to listen. */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
let voices: Promise<any> | undefined;

/** Speaks `text` into a wav file and returns how long it lasts, in seconds. */
export async function speak(text: string, voice: string, file: string): Promise<number> {
  voices ??= import("kokoro-js").then(({ KokoroTTS }) => KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", { dtype: "q8", device: "cpu" }));
  const spoken = await (await voices).generate(sayable(text), { voice });
  await spoken.save(file);
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  return Number(stdout);
}

/** What the phone line leaves of a voice: 300 to 3400 Hz, 8 kHz, mu-law. */
export async function overThePhone(file: string, out: string): Promise<void> {
  await run("ffmpeg", ["-y", "-v", "error", "-i", file, "-af", "highpass=f=300,lowpass=f=3400", "-ar", "8000", "-ac", "1", "-c:a", "pcm_mulaw", out]);
}

/** Writes down what was said, from the phone-quality sound. */
export async function listen(file: string, about: string): Promise<string> {
  const form = new FormData();
  form.set("file", new Blob([await readFile(file)], { type: "audio/wav" }), "said.wav");
  form.set("model", "whisper-large-v3-turbo");
  form.set("prompt", about);
  const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", { method: "POST", headers: { authorization: `Bearer ${process.env.GROQ_API_KEY}` }, body: form });
  if (!response.ok) throw new Error(`Whisper said ${response.status}: ${await response.text()}`);
  return ((await response.json()) as { text: string }).text.trim();
}

/** Street numbers digit by digit, the way people say them. */
const sayable = (text: string) => text.replace(/\b(\d)(\d{2})\b(?= [A-Z])/g, (_, a, b) => `${a} ${b}`).replace(/[*_#]/g, "");
