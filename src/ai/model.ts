/** A language model behind an OpenAI-style address. Every answer says what it cost. */

export interface ToolCall { id: string; function: { name: string; arguments: string } }

export interface Message {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[] | null;
  tool_call_id?: string;
}

export interface Tool {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ModelSettings {
  url: string;
  name: string;
  effort: string;
  price: { read: number; written: number };
}

interface Answer {
  choices: { message: Message }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; estimated_cost?: number };
}

/** The most it may write in one answer, its thinking included. */
const LONGEST = 12_000;
const TROUBLE: Record<number, string> = {
  401: "doesn't accept the key", 402: "has no credit left", 429: "is too busy",
};

export class Model {
  readonly #key: string;
  readonly #settings: ModelSettings;
  readonly #fetch: typeof fetch;

  constructor(key: string, settings: ModelSettings, fetcher: typeof fetch = fetch) {
    this.#key = key;
    this.#settings = settings;
    this.#fetch = (...args) => fetcher(...args);
  }

  async ask(messages: readonly Message[], tools: readonly Tool[]): Promise<{ message: Message; cost: number }> {
    const { url, name, effort, price } = this.#settings;
    const response = await this.#fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${this.#key}`, "content-type": "application/json" },
      body: JSON.stringify({ model: name, messages, tools, reasoning_effort: effort, max_tokens: LONGEST }),
      signal: AbortSignal.timeout(180_000),
    });
    if (!response.ok) {
      // The details stay in the private log, because events are shown on the website.
      console.error(response.status, (await response.text()).slice(0, 500));
      throw new Error(`the language model ${TROUBLE[response.status] ?? `failed with error ${response.status}`}`);
    }
    const { choices, usage } = await response.json() as Answer;
    const message = choices[0]?.message;
    if (!message) throw new Error("the language model sent an empty answer");
    // Without a bill, assume a large one, so that the budget still holds.
    const { prompt_tokens: read = 50_000, completion_tokens: written = LONGEST } = usage ?? {};
    return { message, cost: usage?.estimated_cost ?? (read * price.read + written * price.written) / 1e6 };
  }
}
