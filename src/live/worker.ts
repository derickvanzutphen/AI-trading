/** The Cloudflare side: a clock that rings every minute, and one desk that answers it. */

import { DurableObject } from "cloudflare:workers";
import { config } from "../config.ts";
import { Alpaca } from "./alpaca.ts";
import { Desk } from "./desk.ts";
import { Store } from "./store.ts";

export interface Env {
  DESK: DurableObjectNamespace<TradingDesk>;
  ALPACA_KEY_ID?: string;
  ALPACA_SECRET_KEY?: string;
  PAUSED?: string;
}

/** A single object with its own database, so two copies of the bot can never trade at once. */
export class TradingDesk extends DurableObject<Env> {
  readonly #store = new Store(this.ctx.storage.sql);
  readonly #desk = this.#open();
  #busy = false;
  #page = { at: 0, body: "" };

  #open(): Desk | null {
    const { ALPACA_KEY_ID: key, ALPACA_SECRET_KEY: secret, PAUSED } = this.env;
    if (!key || !secret) return null;
    const alpaca = new Alpaca(key.trim(), secret.trim());
    return new Desk({ store: this.#store, alpaca, config, paused: PAUSED === "true" });
  }

  async tick(): Promise<void> {
    // A slow minute must finish before the next one starts.
    if (!this.#desk || this.#busy) return;
    this.#busy = true;
    try {
      await this.#desk.tick(Date.now());
      this.#store.set("trouble", null);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (this.#store.get("trouble") !== message) {
        this.#store.log(Date.now(), "warning", message);
        this.#store.set("trouble", message);
      }
    } finally {
      this.#busy = false;
    }
  }

  /** Built at most twice a minute, so a busy website can't use up the desk's free allowance. */
  state(): string {
    const now = Date.now();
    if (now - this.#page.at > 30_000) {
      this.#page = { at: now, body: JSON.stringify(this.#desk?.state(now) ?? { waiting: true }) };
    }
    return this.#page.body;
  }
}

const desk = (env: Env) => env.DESK.get(env.DESK.idFromName("desk"));

export default {
  async scheduled(_event, env) {
    await desk(env).tick();
  },
  async fetch(request, env) {
    if (new URL(request.url).pathname !== "/api/state" || request.method !== "GET") {
      return new Response("Not found", { status: 404 });
    }
    return new Response(await desk(env).state(), {
      headers: { "content-type": "application/json", "cache-control": "public, max-age=30" },
    });
  },
} satisfies ExportedHandler<Env>;
