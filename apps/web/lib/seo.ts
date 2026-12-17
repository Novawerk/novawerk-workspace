import type { PublicProject } from "@nw/contracts";
import type { Metadata } from "next";

import { CONTACT_EMAIL, GITHUB_URL, SITE_NAME, SITE_URL, TAGLINE } from "@/lib/site";

/**
 * Profiles that are Novawerk's own, for `sameAs` in the structured data. Add the LinkedIn
 * company page here once its address is final.
 */
export const SAME_AS: string[] = [GITHUB_URL];

/**
 * A page's title, description and address, set the same way for search engines and link previews.
 * Next merges metadata shallowly: a page without its own `openGraph` would share the home page's
 * preview title, so every indexed page sets it here.
 */
export function pageMetadata({
  title,
  description,
  path,
  ...rest
}: { title: string; description: string; path: string } & Omit<Metadata, "title" | "description">): Metadata {
  const fullTitle = `${title} · ${SITE_NAME}`;
  // A page's own `openGraph` drops the root's card, so name it again.
  const images = [{ url: "/opengraph-image", width: 1200, height: 630, alt: `${SITE_NAME} — ${TAGLINE}` }];
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: { type: "website", siteName: SITE_NAME, locale: "en_US", url: path, title: fullTitle, description, images },
    twitter: { card: "summary_large_image", title: fullTitle, description, images },
    ...rest,
  };
}

/** Who Novawerk is, for search engines: the organisation and the site. */
export function siteJsonLd(description: string) {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "NGO",
        "@id": `${SITE_URL}/#organization`,
        name: SITE_NAME,
        url: SITE_URL,
        logo: `${SITE_URL}/icon.svg`,
        slogan: TAGLINE,
        description,
        email: CONTACT_EMAIL,
        nonprofitStatus: "Nonprofit",
        sameAs: SAME_AS,
      },
      {
        "@type": "WebSite",
        "@id": `${SITE_URL}/#website`,
        url: SITE_URL,
        name: SITE_NAME,
        description,
        inLanguage: "en",
        publisher: { "@id": `${SITE_URL}/#organization` },
      },
    ],
  };
}

/** The portfolio on the home page, as a list of projects Novawerk builds. */
export function projectsJsonLd(projects: PublicProject[]) {
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: "Novawerk projects",
    itemListElement: projects.map((project, i) => ({
      "@type": "ListItem",
      position: i + 1,
      item: {
        "@type": "CreativeWork",
        name: project.title,
        description: project.tagline ?? project.description,
        ...(project.link ? { url: project.link } : {}),
        ...(project.coverUrl ? { image: project.coverUrl } : {}),
        ...(project.year ? { dateCreated: String(project.year) } : {}),
        creator: { "@id": `${SITE_URL}/#organization` },
      },
    })),
  };
}
