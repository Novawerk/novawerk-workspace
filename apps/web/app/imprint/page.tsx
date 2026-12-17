import type { Metadata } from "next";

import { LegalArticle } from "@/components/legal-page";
import { getLegalPage } from "@/lib/knowledge";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "Imprint",
  description: "Legal notice (Impressum) for novawerk.io.",
  path: "/imprint",
});

export default function ImprintPage() {
  return <LegalArticle page={getLegalPage("imprint")} eyebrowText="Legal" />;
}
