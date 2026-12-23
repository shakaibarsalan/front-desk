# Front desk

A phone receptionist for home-service companies. It answers when the office is closed, wakes the on-call plumber in an emergency, books the visit, and texts everyone who needs to know. The voice agent speaks in [Retell](https://www.retellai.com)'s format, and everything behind it runs in n8n.

**[Watch a call (1:30)](https://shakaibarsalan.github.io/front-desk/)**

[![The phone call on the left, what the office gets on the right](docs/still.jpg)](https://shakaibarsalan.github.io/front-desk/)

## What happens on a call

A pipe bursts at nine in the evening.

1. The agent answers, asks the caller to close the main valve, and takes the name and the address.
2. n8n looks at the rota, texts the plumber on call what is coming, and the agent rings that number.
3. Nobody picks up. n8n saves an urgent call back and texts the plumber and the owner.
4. The agent offers the first opening. The caller says yes, and n8n books it and texts the caller.
5. After the call the owner gets a summary, the call log gets a line, and the agency's webhook gets the same data.

A call that nobody answers gets a text back within seconds.

## The workflows

| File | Started by | What it does |
| --- | --- | --- |
| `find-openings` | the agent | Asks the schedule for the next free times, or for times on the day the caller wants, and puts them into words |
| `book-visit` | the agent | Finds or adds the customer, books, texts the customer and the owner |
| `who-is-on-call` | the agent | Reads the rota and texts that person what is coming |
| `urgent-callback` | the agent | Saves a call back when nobody took the transfer, and tells two people |
| `after-the-call` | Retell, `call_analyzed` | Sends the summary to the owner, the call log and the agency |
| `missed-call` | Twilio, call status | Texts the caller back |
| `something-broke` | any workflow that fails | Texts whoever fixes it |

Some things they take care of:

- Two callers can't get the same time. The second one is offered another.
- One call makes one visit. If the agent books twice, nothing changes, and if the caller picks another time, the visit moves.
- Nothing is booked under a missing name, or a made-up one like "Caller". An emergency goes through without a name, and always with the number to ring back.
- The agent gets its answer before the texts go out, so the caller doesn't wait for them.
- If the schedule is down, the agent promises no time, the plumber and the owner still get their texts, and whoever maintains the system gets one too.
- A text that fails is tried again.
- Requests without the key are turned away.

## Try it

You need Docker and Node 24 or newer.

```sh
npm install
npm run up      # n8n on http://localhost:5679, with the workflows loaded and switched on
npm test        # 18 tests against that n8n
```

To play a whole call, start the stand-in services in one terminal:

```sh
npm run world
```

Then, in another one:

```sh
export GEMINI_API_KEY=...   # the free tier is enough
export GROQ_API_KEY=...     # only for calls with sound, also free
npm run call burst-pipe             # with sound, needs ffmpeg
npm run call price-asker -- --text  # text only
```

There are three callers in `demo/callers`: a burst pipe, someone who only wants a price, and an emergency in Spanish. A second model plays the caller, so no two calls are the same.

## What is real and what stands in

n8n and its workflows are the real thing, and the requests have the shape that Retell and Twilio send. In the demo, `demo/world.ts` plays the schedule, Twilio, the call log and the agency's webhook, and free voices play the phone call.

To use it for a company:

1. In n8n, import `workflows/`, add your own credentials, and set the variables from `compose.yaml`.
2. Point the four schedule steps (openings, customer, visit, call back) at the booking system: Jobber, Housecall Pro, ServiceTitan or a Google Calendar. Each has its own API, so this is the part that takes work.
3. In Retell, create a single-prompt agent from `agent/prompt.md` and `agent/tools.json`, with your n8n address and key. Set `company` as a dynamic variable, change the time zone in the prompt, and point the agent's webhook at `after-the-call`.
4. In Twilio, point the call status callback at `missed-call`. Business texting in the US needs an A2P 10DLC registration, so start that early.

## Licence

MIT. Made by [Shakaib Arsalan](https://shakaib.dev).
