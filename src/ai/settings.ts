/** Every setting of the AI trader. It has a paper account of its own, so it never touches the money of the rules. */

import type { Limits } from "../core/risk.ts";
import type { ModelSettings } from "./model.ts";

export const settings = {
  /** Raise by one to start again after a hard stop. */
  run: 1,

  model: {
    url: "https://api.deepinfra.com/v1/openai/chat/completions",
    name: "deepseek-ai/DeepSeek-V4.1-Flash-1214",
    effort: "high",
    /** Dollars for a million tokens, for when an answer doesn't say what it cost. */
    price: { read: 0.2, written: 0.6 },
  } satisfies ModelSettings,
  /** The model's name on the website. */
  title: "DeepSeek V4.1 Flash",

  /** Dollars a day for the model. What it doesn't use is saved for later. $5 lasts five months. */
  allowance: 0.033,
  /** How many times it may ask or act before a look has to end. */
  steps: 8,

  /** The same limits as the rules, except that a single company can fall much further than an index. */
  limits: { single: 0.35, gross: 1, dailyLoss: 0.08, stop: 0.5, brake: null } satisfies Limits,

  /** It may only trade what a real account of this size could buy and sell without moving the price. */
  liquid: { price: 5, dollars: 50e6, spread: 0.005 },
};
