import type { Metadata } from "next";

import { AiCheck } from "@/components/ai-check/ai-check";

export const metadata: Metadata = {
  title: "Does AI know your shop? · LengSaeb",
  description:
    "Type your shop's name. We ask ChatGPT-style AI assistants what they know about it, and whether they recommend it. Free, nothing is stored.",
  alternates: { canonical: "/lengsaeb" },
};

export default function LengSaebPage() {
  return <AiCheck />;
}
