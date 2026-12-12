// What the check asks each engine, and how it reads the answers. Pure functions (tested).

import type { AiCheckLang, AiCheckVerdict } from "@nw/contracts";

export interface ShopQuery {
  shop: string;
  city: string;
  category: string;
  url?: string | undefined;
  lang: AiCheckLang;
}

const LANGUAGE: Record<AiCheckLang, string> = { zh: "Simplified Chinese", de: "German", en: "English" };

/** Asked by name: what does the engine know about this one shop? */
export function aboutPrompt(q: ShopQuery): string {
  return [
    `What do you know about the business "${q.shop}" (${q.category}) in ${q.city}?`,
    q.url ? `Its website or map link: ${q.url}` : "",
    "",
    "Start with one line that is exactly one of:",
    "VERDICT: KNOWN (you can describe this specific business)",
    "VERDICT: PARTLY (you know something about it but are unsure)",
    "VERDICT: UNKNOWN (you know nothing about it)",
    "",
    `Then, in ${LANGUAGE[q.lang]} and at most 120 words: what it is, where it is, what it offers, what people say about it.`,
    "Say only what you actually know or found. Do not guess or invent details.",
  ]
    .filter((line, i, all) => line !== "" || all[i - 1] !== "")
    .join("\n");
}

/** Asked without the name, as a customer would: does the shop come up? */
export function recommendPrompt(q: ShopQuery): string {
  return [
    `I'm in ${q.city}. Recommend up to 8 good places for: ${q.category}.`,
    `One line each: the name, then a few words why. Reply in ${LANGUAGE[q.lang]}, no introduction.`,
  ].join("\n");
}

/** The VERDICT line, and the rest of the answer without it. */
export function readAbout(text: string): { verdict: AiCheckVerdict; about: string } {
  const match = /VERDICT:\s*\**\s*(KNOWN|PARTLY|UNKNOWN)\b/i.exec(text);
  const about = text.replace(/^.*VERDICT:.*$/im, "").trim();
  if (match) return { verdict: match[1]!.toLowerCase() as AiCheckVerdict, about };
  return { verdict: about ? "partly" : "unknown", about };
}

/** Lowercase letters, digits and CJK only: "Café Lumière!" → "cafelumiere". */
export function normalize(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

/** Words that say what a place is, not which place it is. */
const GENERIC = new Set(["restaurant", "cafe", "bar", "the", "der", "die", "das", "und", "and", "berlin", "shop", "studio", "store", "bistro", "imbiss"]);

/** True when the shop's name appears in the text: whole, or every distinctive word of it. */
export function mentions(text: string, shop: string): boolean {
  const haystack = normalize(text);
  const whole = normalize(shop);
  if (whole.length >= 2 && haystack.includes(whole)) return true;
  const words = shop
    .split(/[\s\-–—_,.&/'’()]+/)
    .map(normalize)
    .filter((w) => w.length >= 3 && !GENERIC.has(w));
  return words.length > 0 && words.every((w) => haystack.includes(w));
}
