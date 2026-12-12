"use client";

import { useState, useSyncExternalStore } from "react";

import {
  AI_CHECK_LANGS,
  aiCheckInput,
  type AiCheckEngine,
  type AiCheckLang,
  type AiCheckResult,
} from "@nw/contracts";

import { buttonAccent, container, eyebrow, field, fieldHint, fieldLabel, textLink } from "../ui";
import { COPY, LANG_NAMES, LENGSAEB_URL, type Copy } from "./copy";

type Row = { engine: AiCheckEngine } & ({ state: "asking" } | { state: "done"; result: AiCheckResult } | { state: "failed" });

const API = (process.env.NEXT_PUBLIC_API_URL ?? "").trim().replace(/\/+$/, "");

const noSubscribe = () => () => {};

function pickLang(): AiCheckLang {
  const nav = typeof navigator === "undefined" ? "" : navigator.language.toLowerCase();
  if (nav.startsWith("de")) return "de";
  if (nav.startsWith("en")) return "en";
  return "zh";
}

/** "Does AI know your shop?": asks every engine at once and shows each answer as it lands. */
export function AiCheck() {
  // The browser's language until the visitor picks one (zh on the server).
  const detected = useSyncExternalStore(noSubscribe, pickLang, () => "zh" as const);
  const [chosen, setLang] = useState<AiCheckLang | null>(null);
  const lang = chosen ?? detected;
  const [engines, setEngines] = useState<AiCheckEngine[] | null>(null);
  const [form, setForm] = useState({ shop: "", city: "Berlin", category: "", url: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [rows, setRows] = useState<Row[]>([]);
  const [notice, setNotice] = useState<keyof Pick<Copy, "unavailable" | "busy"> | null>(null);
  const t = COPY[lang];

  async function loadEngines(): Promise<AiCheckEngine[]> {
    if (engines) return engines;
    if (!API) return [];
    try {
      const res = await fetch(`${API}/public/ai-check/engines`, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) return [];
      const list = ((await res.json()) as { engines: AiCheckEngine[] }).engines;
      setEngines(list);
      return list;
    } catch {
      return [];
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setNotice(null);
    const parsed = aiCheckInput.safeParse({ ...form, engine: "x", lang, website: "" });
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) next[String(issue.path[0])] ??= issue.message;
      setErrors(next);
      return;
    }
    setErrors({});
    const list = await loadEngines();
    if (!list.length) return setNotice("unavailable");
    setRows(list.map((engine) => ({ engine, state: "asking" })));
    await Promise.all(
      list.map(async (engine) => {
        const row = await askEngine(engine, { ...parsed.data, engine: engine.id });
        if (row === "busy") setNotice("busy");
        setRows((prev) => prev.map((r) => (r.engine.id === engine.id ? (row === "busy" ? { engine, state: "failed" } : row) : r)));
      }),
    );
  }

  const asking = rows.some((r) => r.state === "asking");
  const done = rows.filter((r): r is Row & { state: "done"; result: AiCheckResult } => r.state === "done");
  const hits = done.reduce((n, r) => n + (r.result.verdict !== "unknown" ? 1 : 0) + (r.result.recommended ? 1 : 0), 0);

  return (
    <div className={`${container} py-14 sm:py-20`}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className={eyebrow}>LengSaeb × Novawerk · GEO</p>
        <div role="group" aria-label="Language" className="flex border border-line-strong text-sm">
          {AI_CHECK_LANGS.map((l) => (
            <button
              key={l}
              type="button"
              onClick={() => setLang(l)}
              aria-pressed={lang === l}
              className={`h-9 px-3 ${lang === l ? "bg-ink text-paper" : "bg-paper text-ink hover:bg-subtle"}`}
            >
              {LANG_NAMES[l]}
            </button>
          ))}
        </div>
      </div>

      <h1 className="mt-6 max-w-3xl text-3xl font-semibold tracking-tight text-balance sm:text-5xl">{t.title}</h1>
      <p className="mt-5 max-w-2xl text-lg text-muted">{t.lead}</p>

      <form onSubmit={onSubmit} noValidate className="mt-10 grid max-w-3xl gap-5 border border-line bg-paper p-5 sm:grid-cols-2 sm:p-8">
        <Field id="shop" label={t.shop} hint={t.shopHint} error={errors.shop}>
          <input id="shop" className={field} value={form.shop} onChange={(e) => setForm({ ...form, shop: e.target.value })} aria-invalid={errors.shop ? true : undefined} />
        </Field>
        <Field id="city" label={t.city} error={errors.city}>
          <input id="city" className={field} value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} aria-invalid={errors.city ? true : undefined} />
        </Field>
        <Field id="category" label={t.category} hint={t.categoryHint} error={errors.category}>
          <input id="category" className={field} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} aria-invalid={errors.category ? true : undefined} />
        </Field>
        <Field id="url" label={t.url} hint={t.optional} error={errors.url}>
          <input id="url" type="url" className={field} value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} aria-invalid={errors.url ? true : undefined} />
        </Field>
        <div className="flex flex-col gap-3 sm:col-span-2 sm:flex-row sm:items-center">
          <button type="submit" disabled={asking} className={buttonAccent}>
            {asking ? t.checking : t.start}
          </button>
          <p className="text-sm text-muted">{t.free}</p>
        </div>
      </form>

      {notice ? (
        <p role="alert" className="mt-6 max-w-3xl border border-danger bg-danger-soft px-4 py-3 text-sm text-danger">
          {t[notice]}
        </p>
      ) : null}

      {rows.length ? (
        <section aria-live="polite" className="mt-12 max-w-3xl">
          {done.length ? <p className="text-xl font-semibold tracking-tight">{t.score(hits, done.length * 2)}</p> : null}
          <ul className="mt-5 space-y-4">
            {rows.map((row) => (
              <EngineCard key={row.engine.id} row={row} t={t} />
            ))}
          </ul>
        </section>
      ) : null}

      {done.length && !asking ? (
        <section className="mt-14 grid max-w-5xl gap-8 border-t border-line pt-10 md:grid-cols-2">
          <div>
            <h2 className="text-xl font-semibold tracking-tight">{t.tipsTitle}</h2>
            <ol className="mt-4 list-decimal space-y-2 pl-5 text-[15px]">
              {t.tips.map((tip) => (
                <li key={tip}>{tip}</li>
              ))}
            </ol>
          </div>
          <div className="bg-ink p-6 text-paper sm:p-8">
            <h2 className="text-2xl font-semibold tracking-tight">{t.ctaTitle}</h2>
            <p className="mt-3 text-paper/80">{t.cta}</p>
            <a href={LENGSAEB_URL} className="mt-6 inline-flex h-11 items-center justify-center border border-paper bg-paper px-5 text-sm font-medium text-ink transition-colors duration-150 hover:bg-subtle" target="_blank" rel="noopener">
              {t.ctaButton}
            </a>
          </div>
        </section>
      ) : null}
    </div>
  );
}

async function askEngine(engine: AiCheckEngine, body: unknown): Promise<Row | "busy"> {
  try {
    const res = await fetch(`${API}/public/ai-check`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180_000),
    });
    if (res.status === 429) return "busy";
    if (!res.ok) return { engine, state: "failed" };
    return { engine, state: "done", result: (await res.json()) as AiCheckResult };
  } catch {
    return { engine, state: "failed" };
  }
}

function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string | undefined; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className={fieldLabel}>
        {label}
        {hint ? <span className={`ml-2 ${fieldHint}`}>{hint}</span> : null}
      </label>
      <div className="mt-2">{children}</div>
      {error ? <p className="mt-1 text-sm text-danger">{error}</p> : null}
    </div>
  );
}

function Badge({ good, children }: { good: boolean | null; children: React.ReactNode }) {
  const tone = good === null ? "bg-warn-soft text-warn" : good ? "bg-accent-soft text-accent-deep" : "bg-subtle text-muted";
  return <span className={`inline-block px-2 py-0.5 text-sm font-medium ${tone}`}>{children}</span>;
}

function EngineCard({ row, t }: { row: Row; t: Copy }) {
  const { engine } = row;
  return (
    <li className="border border-line bg-paper p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-lg font-semibold">{engine.label}</h3>
        <span className="font-mono text-xs text-muted">{engine.web ? t.web : t.memory}</span>
      </div>
      {row.state === "asking" ? <p className="mt-3 animate-pulse text-muted">{t.checking}</p> : null}
      {row.state === "failed" ? <p className="mt-3 text-sm text-danger">{t.failed}</p> : null}
      {row.state === "done" ? (
        <>
          <dl className="mt-3 grid gap-2 text-[15px] sm:grid-cols-2">
            <div>
              <dt className="text-sm text-muted">{t.byName}</dt>
              <dd className="mt-1">
                <Badge good={row.result.verdict === "known" ? true : row.result.verdict === "partly" ? null : false}>{t[row.result.verdict]}</Badge>
              </dd>
            </div>
            <div>
              <dt className="text-sm text-muted">{t.asCustomer}</dt>
              <dd className="mt-1">
                <Badge good={row.result.recommended}>{row.result.recommended ? t.recommended : t.notRecommended}</Badge>
              </dd>
            </div>
          </dl>
          <details className="mt-4 text-[15px]">
            <summary className={`cursor-pointer ${textLink} w-fit`}>{t.details}</summary>
            <div className="mt-3 space-y-4">
              {row.result.about ? (
                <div>
                  <p className="text-sm text-muted">{t.said}</p>
                  <p className="mt-1 whitespace-pre-line">{row.result.about}</p>
                </div>
              ) : null}
              <div>
                <p className="text-sm text-muted">{t.recommends}</p>
                <p className="mt-1 whitespace-pre-line">{row.result.recommendations}</p>
              </div>
              {row.result.sources.length ? (
                <div>
                  <p className="text-sm text-muted">{t.sources}</p>
                  <ul className="mt-1 space-y-1 text-sm">
                    {row.result.sources.map((s) => (
                      <li key={s.url}>
                        <a href={s.url} target="_blank" rel="noopener noreferrer" className={`${textLink} break-all`}>
                          {s.title}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          </details>
        </>
      ) : null}
    </li>
  );
}
