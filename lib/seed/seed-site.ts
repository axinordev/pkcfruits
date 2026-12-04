import fs from "fs";
import path from "path";
import type { Payload } from "payload";

import { aboutPageContent } from "@/app/about/constants";
import { contactPageContent } from "@/app/contact/constants";
import { galleryPageContent, galleryRows } from "@/app/gallery/constants";
import {
  aboutSectionContent,
  gallerySectionContent,
  heroSectionContent,
  mapSectionContent,
  newsSectionContent,
  reviewsSectionContent,
} from "@/app/home-page/constants";
import articlesFile from "@/app/news/articles.json";
import detailsFile from "@/app/product-detail/details.json";
import catalog from "@/shared/constants/products.json";
import { footerContent } from "@/shared/constants/site";

const details = detailsFile.products;

/**
 * The first five products were seeded with placeholder countries and a
 * single origin. Each one is recognised by a country it was wrongly listed
 * under, and then gets the real list. A product an editor has already
 * corrected no longer matches and is left alone.
 */
const placeholderProducts: Record<string, { country: string; origin: string }> =
  {
    cherry: { country: "Turkey", origin: "Turkey" },
    kiwi: { country: "Italy", origin: "Iran" },
    apple: { country: "Mexico", origin: "Kashmir" },
    apricot: { country: "Turkey", origin: "Turkey" },
    orange: { country: "Italy", origin: "Australia" },
  };

/**
 * Photos that stood in for products before each one had its own: the five
 * original fruit photos and the leaf.
 */
const standInPhotos = new Set([
  "/apple.png",
  "/apricot.png",
  "/cherry.png",
  "/kiwi.png",
  "/leaves.png",
  "/orange.png",
]);

/** New address → the address the product was first seeded under. */
const renamedProducts: Record<string, string> = { misri: "misri-cherry" };

function isStandIn(image: unknown) {
  if (!image || typeof image !== "object" || !("filename" in image))
    return false;
  return standInPhotos.has(`/${String(image.filename)}`);
}

function mimeType(filename: string) {
  const ext = path.extname(filename).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return "application/octet-stream";
}

const defaultSocial = [
  { platform: "facebook" as const, url: "https://www.facebook.com/pkcfruits/" },
  { platform: "instagram" as const, url: "" },
  { platform: "youtube" as const, url: "" },
];

function text(parts: readonly string[]) {
  return parts.join("\n\n");
}

function relationIds(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.map((item) =>
    typeof item === "string"
      ? item
      : item && typeof item === "object" && "id" in item
        ? String(item.id)
        : "",
  );
}

export async function seedSite(payload: Payload) {
  const media = new Map<string, string>();

  async function photo(publicPath: string, alt: string) {
    const cached = media.get(publicPath);
    if (cached) return cached;
    const filename = path.basename(publicPath);
    const existing = await payload.find({
      collection: "media",
      where: { filename: { equals: filename } },
      limit: 1,
      depth: 0,
    });
    if (existing.docs[0]) {
      media.set(publicPath, existing.docs[0].id);
      return existing.docs[0].id;
    }
    const filePath = path.join(
      process.cwd(),
      "public",
      publicPath.replace(/^\//, ""),
    );
    const data = fs.readFileSync(filePath);
    const created = await payload.create({
      collection: "media",
      data: { alt },
      file: {
        data,
        mimetype: mimeType(filename),
        name: filename,
        size: data.length,
      },
    });
    media.set(publicPath, created.id);
    return created.id;
  }

  async function ensure<T extends "products" | "news" | "gallery">(
    collection: T,
    slug: string,
    data: Record<string, unknown>,
  ) {
    const existing = await payload.find({
      collection,
      where: { slug: { equals: slug } },
      limit: 1,
      depth: 0,
    });
    if (existing.docs[0]) return { id: existing.docs[0].id, created: false };
    const created = await payload.create({ collection, data: data as never });
    return { id: created.id, created: true };
  }

  // A product whose name and address changed keeps its entry: the old one is
  // renamed and given the new text, so the loop below does not add a twin.
  for (const [slug, oldSlug] of Object.entries(renamedProducts)) {
    const detail = details[slug as keyof typeof details];
    const [current, old] = await Promise.all(
      [slug, oldSlug].map((value) =>
        payload.find({
          collection: "products",
          where: { slug: { equals: value } },
          limit: 1,
          depth: 0,
        }),
      ),
    );
    if (current.docs[0] || !old.docs[0] || !detail) continue;
    await payload.update({
      collection: "products",
      id: old.docs[0].id,
      data: {
        name: detail.name,
        slug,
        summary: detail.summary,
        bestFor: detail.bestFor,
        benefits: detail.benefits.body,
      },
    });
  }

  const productIds = new Map<string, string>();
  let created = 0;

  for (const [slug, fruit] of Object.entries(catalog.fruits)) {
    const detail = details[slug as keyof typeof details];
    const placements = catalog.categories.flatMap((category) =>
      category.countries.flatMap((country, order) =>
        country.products.includes(slug)
          ? [
              {
                category: category.id,
                country: country.label,
                order,
              },
            ]
          : [],
      ),
    );
    const saved = await ensure("products", slug, {
      name: detail?.name ?? fruit.name,
      slug,
      image: await photo(fruit.image, fruit.alt),
      origin: detail?.origin,
      summary: detail?.summary,
      availability: detail?.availability.label,
      availabilityNote: detail?.availability.note,
      bestFor: detail?.bestFor,
      benefits: detail?.benefits.body,
      benefitsImage: detail?.benefits.image
        ? await photo(detail.benefits.image.src, detail.benefits.image.alt)
        : undefined,
      season: detail?.season.body,
      detailImage: detail
        ? await photo(detail.hero.src, detail.hero.alt)
        : undefined,
      placements,
    });
    productIds.set(slug, saved.id);
    if (saved.created) created += 1;

    if (saved.created) continue;
    const existing = await payload.findByID({
      collection: "products",
      id: saved.id,
      depth: 1,
    });
    const patch: Record<string, unknown> = {};

    const placeholder = placeholderProducts[slug];
    const stillPlaceholder =
      placeholder &&
      (existing.placements ?? []).some(
        (place) =>
          place.category === "imported" &&
          place.country === placeholder.country,
      );
    if (stillPlaceholder) {
      patch.placements = placements;
      if (existing.origin === placeholder.origin && detail)
        patch.origin = detail.origin;
    }

    // A product still showing a stand-in photo gets its own photo once the
    // seed content has one. A photo an editor uploaded is never replaced.
    if (isStandIn(existing.image) && !standInPhotos.has(fruit.image))
      patch.image = await photo(fruit.image, fruit.alt);
    if (
      detail &&
      isStandIn(existing.detailImage) &&
      !standInPhotos.has(detail.hero.src)
    )
      patch.detailImage = await photo(detail.hero.src, detail.hero.alt);

    if (Object.keys(patch).length > 0)
      await payload.update({
        collection: "products",
        id: saved.id,
        data: patch as never,
      });
  }

  for (const [slug, detail] of Object.entries(details)) {
    const id = productIds.get(slug);
    const existing = await payload.findByID({
      collection: "products",
      id: id || "",
      depth: 0,
    });
    if (relationIds(existing.related).length > 0) continue;
    await payload.update({
      collection: "products",
      id: existing.id,
      data: {
        related: detail.related
          .map((item) => productIds.get(item))
          .filter(Boolean),
      },
    });
  }

  const newsIds = new Map<string, string>();
  for (const article of articlesFile.articles) {
    const saved = await ensure("news", article.slug, {
      title: article.title,
      slug: article.slug,
      date: "2023-01-07T00:00:00.000Z",
      image: await photo(article.card.src, article.card.alt),
      cover: await photo(article.hero.src, article.hero.alt),
      body: text(article.paragraphs),
      featureHeading: article.feature?.heading,
      featureBody: article.feature
        ? text(article.feature.paragraphs)
        : undefined,
      featureImage: article.feature
        ? await photo(article.feature.image.src, article.feature.image.alt)
        : undefined,
    });
    newsIds.set(article.slug, saved.id);
    if (saved.created) created += 1;
  }

  for (const article of articlesFile.articles) {
    const id = newsIds.get(article.slug);
    if (!id) continue;
    const existing = await payload.findByID({
      collection: "news",
      id,
      depth: 0,
    });
    if (relationIds(existing.related).length > 0) continue;
    await payload.update({
      collection: "news",
      id,
      data: {
        related: article.related
          .map((item) => newsIds.get(item))
          .filter(Boolean),
      },
    });
  }

  let galleryOrder = 0;
  for (const row of galleryRows) {
    for (const photoItem of row.photos) {
      const slug = `${row.id}-${galleryOrder}`;
      const saved = await ensure("gallery", slug, {
        slug,
        kind: "photo",
        alt: photoItem.alt,
        order: galleryOrder,
        image: await photo(photoItem.src, photoItem.alt),
      });
      if (saved.created) created += 1;
      galleryOrder += 1;
    }
  }

  const home = await payload.findGlobal({ slug: "home-page", depth: 0 });
  const selectedProducts = ["orange", "apple", "kiwi", "cherry", "apricot"]
    .map((slug) => productIds.get(slug))
    .filter(Boolean);

  await payload.updateGlobal({
    slug: "home-page",
    data: {
      seo: {
        title: home.seo?.title || "PKC Fruits: Ripe. Real. Ready for you.",
        description: home.seo?.description || heroSectionContent.description,
      },
      hero: {
        eyeLabel: home.hero?.eyeLabel || heroSectionContent.eyebrow,
        title: home.hero?.title || heroSectionContent.title,
        description: home.hero?.description || heroSectionContent.description,
        button: home.hero?.button || heroSectionContent.action,
      },
      about: home.about?.title
        ? home.about
        : {
            title: aboutSectionContent.title,
            description: aboutSectionContent.description,
            button: aboutSectionContent.action,
          },
      productsSection: relationIds(home.productsSection?.products).length
        ? home.productsSection
        : {
            badge: catalog.badge,
            title: catalog.accentTitle,
            button: catalog.explore.label,
            products: selectedProducts,
          },
      world: home.world?.title
        ? home.world
        : {
            title: mapSectionContent.title,
            description: mapSectionContent.description,
            stats: mapSectionContent.stats.map(({ value, suffix, label }) => ({
              value,
              suffix,
              label,
            })),
          },
      reviewsSection: home.reviewsSection?.title
        ? home.reviewsSection
        : reviewsSectionContent,
      gallerySection: home.gallerySection?.title
        ? home.gallerySection
        : gallerySectionContent,
      newsSection: relationIds(home.newsSection?.news).length
        ? home.newsSection
        : {
            badge: newsSectionContent.badge,
            title: newsSectionContent.homeTitle,
            description: newsSectionContent.description,
            button: newsSectionContent.viewAll.label,
            news: [...newsIds.values()],
          },
    },
  });

  const about = await payload.findGlobal({ slug: "about-page", depth: 0 });
  if (!about.introTitle) {
    await payload.updateGlobal({
      slug: "about-page",
      data: {
        seoTitle: aboutPageContent.metadata.title,
        seoDescription: aboutPageContent.metadata.description,
        introBadge: aboutPageContent.intro.badge,
        introTitle: aboutPageContent.intro.accentTitle,
        introBody: text(aboutPageContent.intro.paragraphs),
        introImage: await photo(
          aboutPageContent.intro.image.src,
          aboutPageContent.intro.image.alt,
        ),
        stats: aboutPageContent.stats.map(({ value, suffix, label }) => ({
          value,
          suffix,
          label,
        })),
        storyImage: await photo(
          aboutPageContent.story.image.src,
          aboutPageContent.story.image.alt,
        ),
        storyBody: text(aboutPageContent.story.paragraphs),
        foundersBadge: aboutPageContent.founders.badge,
        foundersTitle: aboutPageContent.founders.accentTitle,
        founders: await Promise.all(
          aboutPageContent.founders.members.map(async (member) => ({
            name: member.name,
            role: member.role,
            photo: await photo(member.image, member.imageAlt),
          })),
        ),
      },
    });
  }

  await seedPage(payload, "products-page", {
    seoTitle: "Products | PKC Fruits",
    seoDescription: catalog.title,
    badge: catalog.badge,
    title: catalog.accentTitle,
  });
  await seedPage(payload, "gallery-page", {
    seoTitle: galleryPageContent.metadata.title,
    seoDescription: galleryPageContent.metadata.description,
    badge: galleryPageContent.badge,
    title: galleryPageContent.title,
  });
  await seedPage(payload, "news-page", {
    seoTitle: "Recent News and Events | PKC Fruits",
    seoDescription: "Recent news and events from PKC Fruits.",
    badge: newsSectionContent.badge,
    title: newsSectionContent.title,
  });

  const contact = await payload.findGlobal({ slug: "contact-page", depth: 0 });
  if (!contact.title) {
    await payload.updateGlobal({
      slug: "contact-page",
      data: {
        seoTitle: contactPageContent.metadata.title,
        seoDescription: contactPageContent.metadata.description,
        badge: contactPageContent.badge,
        title: contactPageContent.title,
        image: await photo(
          contactPageContent.image.src,
          contactPageContent.image.alt,
        ),
        enquireTitle: contactPageContent.enquireTitle,
        nameLabel: "Full Name",
        mobileLabel: "Mobile Number",
        emailLabel: "E mail",
        messageLabel: "Message",
        sendLabel: contactPageContent.sendLabel,
        success: contactPageContent.success,
        address: contactPageContent.address,
        email: contactPageContent.email,
        phone: contactPageContent.phone.label,
        social: defaultSocial,
        mapEmbed: contactPageContent.map.src,
      },
    });
  }

  const saved = await payload.findGlobal({ slug: "contact-page", depth: 0 });
  const oneLineAddress = footerContent.address.join(" ");
  const socialMissing = !saved.social?.length;
  const addressNeedsBreak = saved.address === oneLineAddress;
  if (socialMissing || addressNeedsBreak) {
    await payload.updateGlobal({
      slug: "contact-page",
      data: {
        ...(socialMissing ? { social: defaultSocial } : {}),
        ...(addressNeedsBreak
          ? { address: footerContent.address.join("\n") }
          : {}),
      },
    });
  }

  return {
    message:
      created > 0
        ? `Added ${created} items. Existing entries were kept.`
        : "Default content is already in place. Existing entries were kept.",
  };
}

async function seedPage(
  payload: Payload,
  slug: "products-page" | "gallery-page" | "news-page",
  data: {
    seoTitle: string;
    seoDescription: string;
    badge: string;
    title: string;
  },
) {
  const page = await payload.findGlobal({ slug, depth: 0 });
  if (page.title) return;
  await payload.updateGlobal({ slug, data });
}
