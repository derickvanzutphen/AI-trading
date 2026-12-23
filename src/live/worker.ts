/** The Cloudflare side: a clock that rings every minute, and the two desks that answer it. */

import { DurableObject } from "cloudflare:workers";
import versions from "../../site/data/versions.json" with { type: "json" };
import { Model } from "../ai/model.ts";
import { settings } from "../ai/settings.ts";
import { Trader } from "../ai/trader.ts";
import { config } from "../config.ts";
import { Alpaca } from "./alpaca.ts";
import { Desk } from "./desk.ts";
import { Store } from "./store.ts";

export interface Env {
  DESK: DurableObjectNamespace<TradingDesk>;
  AI_DESK: DurableObjectNamespace<AiDesk>;
  ALPACA_KEY_ID?: string;
  ALPACA_SECRET_KEY?: string;
  /** A second paper account, for the AI trader. */
  AI_ALPACA_KEY_ID?: string;
  AI_ALPACA_SECRET_KEY?: string;
  DEEPINFRA_API_KEY?: string;
  PAUSED?: string;
}

/** A single object with its own database, so two copies of a desk can never trade at once. */
abstract class Room extends DurableObject<Env> {
  protected readonly store = new Store(this.ctx.storage.sql);
  #page = { at: 0, body: "" };

  /** One minute of work. */
  protected abstract work(): Promise<boolean>;
  /** What the website shows, or null while the keys are missing. */
  protected abstract show(now: number): object | null;

  async tick(): Promise<boolean> {
    try {
      const more = await this.work();
      this.store.set("trouble", null);
      return more;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (this.store.get("trouble") !== message) {
        this.store.log(Date.now(), "warning", message);
        this.store.set("trouble", message);
      }
      return false;
    }
  }

  /** Built at most twice a minute, so a busy website can't use up the desk's free allowance. */
  state(): string {
    const now = Date.now();
    if (now - this.#page.at > 30_000) {
      this.#page = { at: now, body: JSON.stringify(this.show(now) ?? { waiting: true }) };
    }
    return this.#page.body;
  }
}

/** The desk with fixed rules. */
export class TradingDesk extends Room {
  readonly #desk = this.#open();
  #busy = false;

  #open(): Desk | null {
    const { ALPACA_KEY_ID: key, ALPACA_SECRET_KEY: secret, PAUSED } = this.env;
    if (!key || !secret) return null;
    const alpaca = new Alpaca(key.trim(), secret.trim());
    return new Desk({ store: this.store, alpaca, config, versions, paused: PAUSED === "true" });
  }

  protected async work() {
    // A slow minute must finish before the next one starts.
    if (!this.#desk || this.#busy) return false;
    this.#busy = true;
    try {
      await this.#desk.tick(Date.now());
      return false;
    } finally {
      this.#busy = false;
    }
  }

  protected show(now: number) {
    return this.#desk?.state(now) ?? null;
  }
}

/** The AI trader. It stays off until it has a paper account of its own and a key for the model. */
export class AiDesk extends Room {
  readonly #trader = this.#open();
  #alone = false;

  #open(): Trader | null {
    const { AI_ALPACA_KEY_ID: key, AI_ALPACA_SECRET_KEY: secret, DEEPINFRA_API_KEY: model, PAUSED } = this.env;
    if (!key || !secret || !model) return null;
    return new Trader({
      store: this.store, alpaca: new Alpaca(key.trim(), secret.trim()), paused: PAUSED === "true",
      model: new Model(model.trim(), settings.model),
    });
  }

  protected async work() {
    if (!this.#trader) return false;
    if (!this.#alone) await this.#checkAccounts();
    return this.#trader.tick();
  }

  /** In one account, the two desks would count each other's money as their own. */
  async #checkAccounts() {
    const { ALPACA_KEY_ID, ALPACA_SECRET_KEY, AI_ALPACA_KEY_ID, AI_ALPACA_SECRET_KEY } = this.env;
    const pairs = [[ALPACA_KEY_ID, ALPACA_SECRET_KEY], [AI_ALPACA_KEY_ID, AI_ALPACA_SECRET_KEY]];
    const [rules, own] = await Promise.all(pairs.map(([key, secret]) =>
      key && secret ? new Alpaca(key.trim(), secret.trim()).accountId() : null));
    if (rules === own) throw new Error("The keys of the AI trader open the same paper account as the rules. It needs an account of its own");
    this.#alone = true;
  }

  async step(): Promise<boolean> {
    return await this.#trader?.step() ?? false;
  }

  protected show(now: number) {
    return this.#trader?.state(now) ?? null;
  }
}

const rules = (env: Env) => env.DESK.get(env.DESK.idFromName("desk"));
const ai = (env: Env) => env.AI_DESK.get(env.AI_DESK.idFromName("desk"));

/** Each step of a look is a call of its own, because Cloudflare only allows 50 requests to other sites per call. */
async function think(desk: ReturnType<typeof ai>): Promise<void> {
  for (let more = await desk.tick(); more;) more = await desk.step();
}

export default {
  async scheduled(_event, env) {
    await Promise.all([rules(env).tick(), think(ai(env))]);
  },
  async fetch(request, env) {
    const desk = { "/api/state": rules, "/api/ai": ai }[new URL(request.url).pathname];
    if (!desk || request.method !== "GET") return new Response("Not found", { status: 404 });
    return new Response(await desk(env).state(), {
      headers: { "content-type": "application/json", "cache-control": "public, max-age=30" },
    });
  },
} satisfies ExportedHandler<Env>;
