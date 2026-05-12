import { mkdir, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Escapes special XML characters to prevent malformed output.
 */
function escapeXml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Strips HTML tags from a string (used for descriptionHtml).
 */
function stripHtml(html) {
  if (!html) return "";
  return html.replace(/<[^>]*>/g, "").trim();
}

/**
 * Extracts the numeric ID from a Shopify GID string.
 * e.g. "gid://shopify/ProductVariant/44012345678" → "44012345678"
 */
function extractId(gid) {
  if (!gid) return "";
  const parts = gid.split("/");
  return parts[parts.length - 1];
}

// ---------------------------------------------------------------------------
// Metafield Definition Bootstrapping
// ---------------------------------------------------------------------------

const METAFIELD_DEFINITIONS = [
  {
    name: "Google URL",
    namespace: "custom",
    key: "google_url",
    type: "single_line_text_field",
    description: "Custom Google Shopping link override for this product.",
    ownerType: "PRODUCT",
  },
  {
    name: "Condition",
    namespace: "custom",
    key: "condition",
    type: "single_line_text_field",
    description:
      "Product condition for Google Shopping (new, refurbished, used).",
    ownerType: "PRODUCT",
  },
];

const CHECK_DEFINITION_QUERY = `
  query checkMetafieldDefinition($ownerType: MetafieldOwnerType!, $namespace: String!, $key: String!) {
    metafieldDefinitions(ownerType: $ownerType, first: 1, namespace: $namespace, key: $key) {
      edges {
        node {
          id
        }
      }
    }
  }
`;

const CREATE_DEFINITION_MUTATION = `
  mutation createMetafieldDefinition($definition: MetafieldDefinitionInput!) {
    metafieldDefinitionCreate(definition: $definition) {
      createdDefinition {
        id
        name
      }
      userErrors {
        field
        message
      }
    }
  }
`;

/**
 * Ensures that the required metafield definitions (custom.google_url,
 * custom.condition) exist on the store. Creates them if missing.
 * Safe to call repeatedly — checks before creating.
 */
export async function ensureMetafields(admin) {
  for (const def of METAFIELD_DEFINITIONS) {
    try {
      const checkResponse = await admin.graphql(CHECK_DEFINITION_QUERY, {
        variables: {
          ownerType: def.ownerType,
          namespace: def.namespace,
          key: def.key,
        },
      });

      const checkJson = await checkResponse.json();
      const exists =
        checkJson.data.metafieldDefinitions.edges.length > 0;

      if (!exists) {
        const createResponse = await admin.graphql(
          CREATE_DEFINITION_MUTATION,
          {
            variables: {
              definition: {
                name: def.name,
                namespace: def.namespace,
                key: def.key,
                type: def.type,
                description: def.description,
                ownerType: def.ownerType,
              },
            },
          }
        );

        const createJson = await createResponse.json();
        const errors =
          createJson.data.metafieldDefinitionCreate.userErrors;

        if (errors.length > 0) {
          console.warn(
            `[Google Feed] Metafield ${def.namespace}.${def.key} creation warning:`,
            errors
          );
        } else {
          console.log(
            `[Google Feed] Created metafield definition: ${def.namespace}.${def.key}`
          );
        }
      }
    } catch (error) {
      // Non-fatal — the feed can still generate without the definitions
      console.warn(
        `[Google Feed] Could not ensure metafield ${def.namespace}.${def.key}:`,
        error.message
      );
    }
  }
}

// ---------------------------------------------------------------------------
// GraphQL Query
// ---------------------------------------------------------------------------

const FEED_QUERY = `
  query getProductsForFeed($first: Int!) {
    shop {
      currencyCode
    }
    products(first: $first) {
      pageInfo {
        hasNextPage
        endCursor
      }
      edges {
        node {
          id
          title
          handle
          descriptionHtml
          vendor
          googleUrlMetafield: metafield(namespace: "custom", key: "google_url") {
            value
          }
          conditionMetafield: metafield(namespace: "custom", key: "condition") {
            value
          }
          images(first: 1) {
            edges {
              node {
                url
              }
            }
          }
          variants(first: 100) {
            edges {
              node {
                id
                price
                sku
                barcode
                inventoryQuantity
              }
            }
          }
        }
      }
    }
  }
`;

// ---------------------------------------------------------------------------
// XML Builder
// ---------------------------------------------------------------------------

/**
 * Builds a single <item> XML block from a mapped variant object.
 */
function buildItemXml(variant) {
  let item = "    <item>\n";
  item += `      <g:id>${escapeXml(variant.id)}</g:id>\n`;
  item += `      <g:title>${escapeXml(variant.title)}</g:title>\n`;
  item += `      <g:description>${escapeXml(variant.description)}</g:description>\n`;
  item += `      <g:link>${escapeXml(variant.link)}</g:link>\n`;

  if (variant.imageUrl) {
    item += `      <g:image_link>${escapeXml(variant.imageUrl)}</g:image_link>\n`;
  }

  item += `      <g:availability>${variant.availability}</g:availability>\n`;
  item += `      <g:price>${escapeXml(variant.price)}</g:price>\n`;
  item += `      <g:condition>${escapeXml(variant.condition)}</g:condition>\n`;
  item += `      <g:brand>${escapeXml(variant.vendor)}</g:brand>\n`;

  if (variant.sku) {
    item += `      <g:mpn>${escapeXml(variant.sku)}</g:mpn>\n`;
  }
  if (variant.barcode) {
    item += `      <g:gtin>${escapeXml(variant.barcode)}</g:gtin>\n`;
  }

  item += "    </item>";
  return item;
}

/**
 * Wraps all <item> blocks inside the Google Merchant Center RSS envelope.
 */
function buildFeedXml(shop, items) {
  const itemsXml = items.join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
  <channel>
    <title>Google Shopping Feed - ${escapeXml(shop)}</title>
    <link>https://${escapeXml(shop)}</link>
    <description>Product feed for ${escapeXml(shop)}</description>
${itemsXml}
  </channel>
</rss>`;
}

// ---------------------------------------------------------------------------
// Core Feed Generation
// ---------------------------------------------------------------------------

/**
 * Fetches all products from a shop via GraphQL, transforms them into
 * a Google Merchant Center XML feed, and writes it atomically to disk.
 *
 * @param {string} shop - The shop domain (e.g. "my-store.myshopify.com")
 * @param {object} admin - The authenticated Shopify Admin GraphQL client
 * @returns {{ success: boolean, feedUrl?: string, variantCount?: number, message: string }}
 */
export async function generateFeed(shop, admin) {
  try {
    // 1. Execute GraphQL query
    const response = await admin.graphql(FEED_QUERY, {
      variables: { first: 250 },
    });

    const responseJson = await response.json();
    const currencyCode = responseJson.data.shop.currencyCode;
    const products = responseJson.data.products.edges;

    // 2. Flatten products into variant-level objects
    const mappedVariants = [];

    for (const { node: product } of products) {
      const productLink =
        product.googleUrlMetafield?.value ||
        `https://${shop}/products/${product.handle}`;

      const imageUrl =
        product.images.edges.length > 0
          ? product.images.edges[0].node.url
          : null;

      const cleanDescription = stripHtml(product.descriptionHtml);

      // Use the metafield value if set, otherwise default to "new"
      const condition = product.conditionMetafield?.value || "new";

      for (const { node: variant } of product.variants.edges) {
        mappedVariants.push({
          id: extractId(variant.id),
          title: product.title,
          description: cleanDescription,
          vendor: product.vendor,
          link: productLink,
          imageUrl,
          price: `${variant.price} ${currencyCode}`,
          sku: variant.sku,
          barcode: variant.barcode,
          condition,
          availability:
            variant.inventoryQuantity > 0 ? "in_stock" : "out_of_stock",
        });
      }
    }

    // 3. Build XML string
    const itemsXml = mappedVariants.map(buildItemXml);
    const feedXml = buildFeedXml(shop, itemsXml);

    // 4. Atomic write: write to a temp file, then rename
    //    rename() is atomic on POSIX — prevents corrupt reads if
    //    two webhooks fire simultaneously.
    const feedDir = join(process.cwd(), "public", "feeds");
    await mkdir(feedDir, { recursive: true });

    const fileName = `${shop}.xml`;
    const filePath = join(feedDir, fileName);
    const tmpPath = join(feedDir, `.${fileName}.${randomUUID()}.tmp`);

    await writeFile(tmpPath, feedXml, "utf-8");
    await rename(tmpPath, filePath);

    const feedUrl = `/feeds/${fileName}`;
    console.log(
      `[Google Feed] Written ${mappedVariants.length} variants → ${filePath}`
    );

    return {
      success: true,
      feedUrl,
      variantCount: mappedVariants.length,
      message: `Feed generated with ${mappedVariants.length} variants.`,
    };
  } catch (error) {
    console.error("[Google Feed] Error generating feed:", error);
    return {
      success: false,
      message: `Failed to generate feed: ${error.message}`,
    };
  }
}
