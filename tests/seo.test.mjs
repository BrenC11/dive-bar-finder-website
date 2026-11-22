import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import test from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const canonicalOrigin = "https://divebarfinder.info";
test("city callouts use the correct article before vowel city names", async () => {
  for (const [slug, name] of [["oslo", "Oslo"], ["athens", "Athens"], ["atlanta", "Atlanta"]]) {
    const source = await readFile(path.join(root, `guides/dive-bars-${slug}.html`), "utf8");
    assert.ok(source.includes(`versions of an ${name} night`));
  }
  const { expansionCities } = await import("../seo/expansion-cities.mjs");
  for (const city of expansionCities) {
    assert.doesNotMatch(city.callout, /versions of a [AEIOU]/);
  }
});
const sitemapLeafFiles = [
  "sitemap-core.xml",
  "sitemap-europe.xml",
  "sitemap-north-america.xml",
  "sitemap-world.xml",
];

async function htmlFiles(directory = root) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const location = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await htmlFiles(location)));
    if (entry.isFile() && entry.name.endsWith(".html")) files.push(location);
  }

  return files.sort();
}

function oneMatch(source, expression, label, file) {
  const matches = [...source.matchAll(expression)];
  assert.equal(matches.length, 1, `${file} must have exactly one ${label}`);
  return matches[0][1].replace(/\s+/g, " ").trim();
}

function localFileFor(url) {
  const pathname = decodeURIComponent(url.pathname);
  if (pathname === "/") return path.join(root, "index.html");
  if (pathname.endsWith("/")) return path.join(root, pathname, "index.html");
  return path.join(root, pathname);
}

function plainText(source) {
  const entities = {
    amp: "&",
    apos: "'",
    gt: ">",
    lt: "<",
    nbsp: " ",
    quot: '"',
  };
  return source
    .replace(/<a\b[^>]*>[\s\S]*?<\/a\s*>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (_, entity) => {
      if (entity.startsWith("#x")) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
      if (entity.startsWith("#")) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
      return entities[entity.toLowerCase()] ?? `&${entity};`;
    })
    .replace(/\s+/g, " ")
    .trim();
}

function structuredDataNodes(source) {
  const nodes = [];
  for (const match of source.matchAll(/<script\s+type="application\/ld\+json">([\s\S]*?)<\/script>/gi)) {
    const data = JSON.parse(match[1]);
    for (const item of Array.isArray(data) ? data : [data]) {
      nodes.push(...(Array.isArray(item?.["@graph"]) ? item["@graph"] : [item]));
    }
  }
  return nodes;
}

function visibleFaq(source) {
  const answers = new Map();
  for (const match of source.matchAll(/<details\b[^>]*>[\s\S]*?<summary>([\s\S]*?)<\/summary>[\s\S]*?<(?:div|p)\s+class="answer">([\s\S]*?)<\/(?:div|p)>[\s\S]*?<\/details>/gi)) {
    answers.set(plainText(match[1]), plainText(match[2]));
  }
  const guide = source.match(/<div\s+class="guide-faq">([\s\S]*?)<\/div>/i)?.[1] ?? "";
  for (const match of guide.matchAll(/<h3>([\s\S]*?)<\/h3>\s*<p>([\s\S]*?)<\/p>/gi)) {
    answers.set(plainText(match[1]), plainText(match[2]));
  }
  return answers;
}

test("every HTML page has unique indexable metadata and valid JSON-LD", async () => {
  const titles = new Map();
  const descriptions = new Map();
  const canonicals = new Map();

  for (const file of await htmlFiles()) {
    const relative = path.relative(root, file);
    const source = await readFile(file, "utf8");
    const title = oneMatch(source, /<title>([\s\S]*?)<\/title>/gi, "title", relative);
    const description = oneMatch(
      source,
      /<meta\s+name="description"\s+content="([^"]+)"\s*\/?>/gi,
      "meta description",
      relative,
    );
    const canonical = oneMatch(
      source,
      /<link\s+rel="canonical"\s+href="([^"]+)"\s*\/?>/gi,
      "canonical",
      relative,
    );

    oneMatch(source, /<h1(?:\s[^>]*)?>([\s\S]*?)<\/h1>/gi, "H1", relative);
    assert.match(canonical, /^https:\/\/divebarfinder\.info\//, `${relative} canonical must use the preferred origin`);
    assert.equal(titles.has(title), false, `${relative} duplicates title from ${titles.get(title)}`);
    assert.equal(
      descriptions.has(description),
      false,
      `${relative} duplicates description from ${descriptions.get(description)}`,
    );
    assert.equal(
      canonicals.has(canonical),
      false,
      `${relative} duplicates canonical from ${canonicals.get(canonical)}`,
    );
    titles.set(title, relative);
    descriptions.set(description, relative);
    canonicals.set(canonical, relative);

    for (const match of source.matchAll(/<script\s+type="application\/ld\+json">([\s\S]*?)<\/script>/gi)) {
      assert.doesNotThrow(() => JSON.parse(match[1]), `${relative} contains invalid JSON-LD`);
    }
  }
});

test("sitemap index, child maps and text fallback contain every canonical HTML page once", async () => {
  const sitemapIndex = await readFile(path.join(root, "sitemap.xml"), "utf8");
  assert.match(sitemapIndex, /<sitemapindex\s+xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
  const childLocations = [...sitemapIndex.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
  assert.deepEqual(
    childLocations,
    sitemapLeafFiles.map((file) => `${canonicalOrigin}/${file}`),
  );

  const locations = [];
  for (const file of sitemapLeafFiles) {
    const sitemap = await readFile(path.join(root, file), "utf8");
    assert.match(sitemap, /<urlset\s+xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
    locations.push(...[...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]));
  }
  assert.equal(new Set(locations).size, locations.length, "child sitemaps contain duplicate URLs");

  const canonicals = [];
  for (const file of await htmlFiles()) {
    const source = await readFile(file, "utf8");
    canonicals.push(oneMatch(source, /<link\s+rel="canonical"\s+href="([^"]+)"\s*\/?>/gi, "canonical", file));
  }

  assert.deepEqual(locations.sort(), canonicals.sort());
  const textLocations = (await readFile(path.join(root, "sitemap.txt"), "utf8"))
    .trim()
    .split("\n");
  assert.deepEqual(textLocations.sort(), canonicals.sort());
  for (const location of locations) {
    assert.equal(existsSync(localFileFor(new URL(location))), true, `${location} does not resolve locally`);
  }
});

test("sitemap modification dates do not predate visible page metadata", async () => {
  const sitemapDates = new Map();
  for (const file of sitemapLeafFiles) {
    const source = await readFile(path.join(root, file), "utf8");
    for (const match of source.matchAll(/<url>\s*<loc>([^<]+)<\/loc>\s*<lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod>/g)) {
      sitemapDates.set(match[1], match[2]);
    }
  }
  for (const file of await htmlFiles()) {
    const source = await readFile(file, "utf8");
    const canonical = source.match(/<link\s+rel="canonical"\s+href="([^"]+)"/i)?.[1];
    const modified = source.match(/"dateModified":\s*"(\d{4}-\d{2}-\d{2})"/)?.[1];
    if (modified) assert.ok(sitemapDates.get(canonical) >= modified, `${file} has a stale sitemap date`);
  }
});

test("FAQ structured data exactly matches the visible questions and answers", async () => {
  for (const file of await htmlFiles()) {
    const source = await readFile(file, "utf8");
    const faqPages = structuredDataNodes(source).filter((node) => node?.["@type"] === "FAQPage");
    if (faqPages.length === 0) continue;

    const relative = path.relative(root, file);
    assert.equal(faqPages.length, 1, `${relative} must have exactly one FAQPage node`);
    const visible = visibleFaq(source);
    const structured = new Map(faqPages[0].mainEntity.map((question) => [
      plainText(question.name),
      plainText(question.acceptedAnswer?.text ?? ""),
    ]));
    assert.deepEqual(structured, visible, `${relative} FAQ schema must match visible copy`);
  }
});

test("local links and assets resolve", async () => {
  for (const file of await htmlFiles()) {
    const relative = path.relative(root, file);
    const source = await readFile(file, "utf8");
    const pageUrl = new URL(relative === "index.html" ? "/" : `/${relative}`, canonicalOrigin);

    for (const match of source.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const target = match[1];
      if (/^(?:https?:|mailto:|tel:|data:|#)/.test(target)) continue;
      const url = new URL(target, pageUrl);
      assert.equal(
        existsSync(localFileFor(url)),
        true,
        `${relative} links to missing local target ${target}`,
      );
    }
  }
});

test("city guide headings avoid the generator's awkward city article", async () => {
  const generator = await readFile(path.join(root, "generate-world-guides.mjs"), "utf8");
  assert.match(generator, /How to find a dive bar in \$\{city\.short\} tonight/);
  for (const file of await htmlFiles(path.join(root, "guides"))) {
    const source = await readFile(file, "utf8");
    assert.doesNotMatch(source, /How to find a [AEIOU][^<]* dive tonight/i, file);
  }
});

test("generated regional guide links use properly capitalised names", async () => {
  const generator = await readFile(path.join(root, "generate-world-guides.mjs"), "utf8");
  assert.match(generator, /Explore \$\{regionalLabel\} guides/);
  for (const file of await htmlFiles(path.join(root, "guides"))) {
    const source = await readFile(file, "utf8");
    assert.doesNotMatch(source, /Explore (?:europe|north america) guides/, file);
  }
});

test("Vienna guide links night travel advice to Wiener Linien timetables", async () => {
  const source = await readFile(path.join(root, "guides/dive-bars-vienna.html"), "utf8");
  const config = await readFile(path.join(root, "seo/expansion-cities.mjs"), "utf8");
  assert.match(source, /Wiener Linien lists Nightline routes and current timetables together/);
  assert.match(source, /href="https:\/\/tramwm\.wienerlinien\.at\/web\/guest\/fahrplaene"/);
  assert.match(config, /city\.slug === "vienna"/);
  assert.match(config, /city\.transportUrl = "https:\/\/tramwm\.wienerlinien\.at\/web\/guest\/fahrplaene"/);
});

test("the 54-page programmatic SEO cohort is implemented and linked from regional hubs", async () => {
  const manifest = JSON.parse(await readFile(path.join(root, "seo/page-manifest.json"), "utf8"));
  assert.equal(manifest.length, 54);
  assert.equal(new Set(manifest.map((page) => page.slug)).size, manifest.length);
  assert.equal(new Set(manifest.map((page) => page.primary_query)).size, manifest.length);

  for (const page of manifest) {
    const hub = await readFile(localFileFor(new URL(page.hub_path, canonicalOrigin)), "utf8");
    const source = await readFile(localFileFor(new URL(page.canonical_path, canonicalOrigin)), "utf8");
    const pageHref = `${path.basename(page.slug)}.html`;
    assert.equal(page.page_family, "city-guide");
    assert.equal(page.indexing_decision, "index");
    assert.ok(page.evidence.length > 0);
    assert.ok(Object.keys(page.template_fields).length > 0);
    assert.equal(existsSync(localFileFor(new URL(page.canonical_path, canonicalOrigin))), true);
    assert.match(hub, new RegExp(`href="${path.basename(page.canonical_path)}"`));
    assert.match(source, /class="district-board"/);
    assert.match(source, /class="guide-faq"/);
    assert.match(source, /Getting home changes the search/);
    for (const inboundPath of page.internal_links_in) {
      const inboundFile = localFileFor(new URL(`${inboundPath}.html`, canonicalOrigin));
      const inboundSource = await readFile(inboundFile, "utf8");
      assert.match(inboundSource, new RegExp(`href="${pageHref}"`));
    }
    for (const outboundPath of page.internal_links_out) {
      assert.match(source, new RegExp(`href="${path.basename(outboundPath)}\\.html"`));
    }
  }
});

test("Chicago guide keeps its official return-journey link in visible content", async () => {
  const source = await readFile(path.join(root, "guides/dive-bars-chicago.html"), "utf8");
  assert.match(source, /href="https:\/\/www\.transitchicago\.com\/"/);
  assert.match(source, /Plan your route and check CTA service alerts/);
  assert.match(source, /"dateModified": "2026-10-02"/);
});

test("Austin guide links its Night Owl advice to the official service page", async () => {
  const source = await readFile(path.join(root, "guides/dive-bars-austin.html"), "utf8");
  const generator = await readFile(path.join(root, "generate-world-guides.mjs"), "utf8");
  assert.match(source, /CapMetro's Night Owl\s+buses serve selected late-night corridors/);
  assert.match(source, /href="https:\/\/www\.capmetro\.org\/latenight"/);
  assert.match(generator, /transportUrl: "https:\/\/www\.capmetro\.org\/latenight"/);
});

test("Tokyo guide links last-train planning to operator timetables", async () => {
  const source = await readFile(path.join(root, "guides/dive-bars-tokyo.html"), "utf8");
  const generator = await readFile(path.join(root, "generate-world-guides.mjs"), "utf8");
  assert.match(source, /Tokyo Metro publishes station\s+timetables for its own lines/);
  assert.match(source, /href="https:\/\/www\.tokyometro\.jp\/lang_en\/station\/index03\.html"/);
  assert.match(generator, /transportUrl: "https:\/\/www\.tokyometro\.jp\/lang_en\/station\/index03\.html"/);
});

test("city guides without a city-specific scene label do not display London", async () => {
  const styles = await readFile(path.join(root, "styles.css"), "utf8");
  assert.match(styles, /content: var\(--scene-label, "NIGHT \/ FIELD NOTES"\)/);
});

test("Toronto guide links to current official TTC journey information", async () => {
  const source = await readFile(path.join(root, "guides/dive-bars-toronto.html"), "utf8");
  assert.match(source, /href="https:\/\/www\.ttc\.ca\/riding-the-ttc\/stay-informed"/);
  assert.match(source, /Check the TTC trip planner and live service alerts/);
  assert.match(source, /"dateModified": "2026-10-03"/);
});

test("Portland guide distinguishes live shows from a quiet bar night using the venue source", async () => {
  const source = await readFile(path.join(root, "guides/dive-bars-portland.html"), "utf8");
  assert.match(source, /href="https:\/\/www\.nofunportland\.com\/"/);
  assert.match(source, /cover is cash only at the door/);
  assert.match(source, /Check the current listing before you leave/);
  assert.match(source, /"dateModified": "2026-10-05"/);
});

test("the world atlas links both regional crawl hubs", async () => {
  const hub = await readFile(path.join(root, "guides/cities.html"), "utf8");
  assert.match(hub, /href="europe\.html"/);
  assert.match(hub, /href="north-america\.html"/);
});

test("Edinburgh links night travel planning to Lothian's maintained service page", async () => {
  const source = await readFile(path.join(root, "guides/dive-bars-edinburgh.html"), "utf8");
  const generator = await readFile(path.join(root, "generate-world-guides.mjs"), "utf8");
  assert.match(source, /href="https:\/\/www\.lothianbuses\.com\/our-services\/nightbus\/"/);
  assert.match(generator, /transportUrl: "https:\/\/www\.lothianbuses\.com\/our-services\/nightbus\/"/);
  assert.match(source, /Do not assume the daytime bus you arrived on is your route home/);
  assert.match(source, /"datePublished": "2026-07-18"/);
  assert.match(source, /"dateModified": "2026-10-17"/);
});

test("Helsinki keeps its source-backed bar and gig distinction in the generator", async () => {
  const source = await readFile(path.join(root, "guides/dive-bars-helsinki.html"), "utf8");
  const { expansionCities } = await import("../seo/expansion-cities.mjs");
  const city = expansionCities.find((entry) => entry.slug === "helsinki");
  assert.ok(source.includes(city.localExample));
  assert.match(source, /href="https:\/\/barloose\.com\/en\/meista\/"/);
  assert.match(source, /href="https:\/\/barloose\.com\/en\/live\/"/);
  assert.match(source, /room, music and admission details/);
});

test("Liverpool distinguishes the garden bar from associated event spaces", async () => {
  const source = await readFile(path.join(root, "guides/dive-bars-liverpool.html"), "utf8");
  const generator = await readFile(path.join(root, "generate-world-guides.mjs"), "utf8");
  for (const text of ["Kazimier Stockroom and Kazimier Lounge", "check which space the listing names", 'href="https://www.invisiblewindfactory.com/kaz-garden/"']) {
    assert.ok(source.includes(text));
    assert.ok(generator.includes(text));
  }
  assert.match(source, /"datePublished": "2026-09-02"/);
  assert.match(source, /"dateModified": "2026-10-22"/);
});

test("New York places the Bushwick and Ridgewood search area across both boroughs", async () => {
  const source = await readFile(path.join(root, "guides/dive-bars-new-york.html"), "utf8");
  const generator = await readFile(path.join(root, "generate-world-guides.mjs"), "utf8");
  assert.match(source, /<span>Brooklyn \/ Queens<\/span>\s*<h3>Bushwick & Ridgewood<\/h3>/);
  for (const text of ["Bushwick is in Brooklyn; neighbouring Ridgewood is in Queens.", "https://www.nyctourism.com/new-york/queens/ridgewood/"]) {
    assert.ok(source.includes(text));
    assert.ok(generator.includes(text));
  }
});

test("Birmingham keeps official return planning and FAQ guidance in sync", async () => {
  const source = await readFile(path.join(root, "guides/dive-bars-birmingham.html"), "utf8");
  const { expansionCities } = await import("../seo/expansion-cities.mjs");
  const city = expansionCities.find((entry) => entry.slug === "birmingham");
  assert.ok(source.includes(city.transport));
  assert.ok(source.includes(city.faq[2][1]));
  assert.match(source, /href="https:\/\/www\.tfwm\.org\.uk\/plan-your-journey\/"/);
  assert.match(source, /"datePublished": "2026-09-02"/);
  assert.equal(JSON.parse(source.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])["@graph"].find((entry) => entry["@type"] === "Article").dateModified, city.modified);
});
