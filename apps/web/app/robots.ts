import type { MetadataRoute } from "next";

import { SITE_URL } from "@/lib/site";

/**
 * Pages that are only for one signed-in person say `noindex` themselves; they stay crawlable so
 * search engines can read that. Only what is never a page is blocked here.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/dev/", "/chat"] },
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
