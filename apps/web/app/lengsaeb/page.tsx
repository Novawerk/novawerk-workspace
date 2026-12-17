import type { Metadata } from "next";

import { AiCheck } from "@/components/ai-check/ai-check";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "Does AI know your shop? · LengSaeb",
  description: "Type your shop's name. We ask ChatGPT-style AI assistants what they know about it, and whether they recommend it. Free, nothing is stored.",
  path: "/lengsaeb",
});

export default function LengSaebPage() {
  return <AiCheck />;
}
