import { json } from "@remix-run/node";
import { useActionData, useSubmit } from "@remix-run/react";
import {
  Page,
  Layout,
  Text,
  Card,
  Button,
  BlockStack,
  List,
  Link,
  InlineStack,
  Banner,
} from "@shopify/polaris";
import { authenticate } from "../shopify.server";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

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
// GraphQL Query — fetches shop currency + products with metafield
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
  item += `      <g:condition>new</g:condition>\n`;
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
// Remix Loader & Action
// ---------------------------------------------------------------------------

export const loader = async ({ request }) => {
  await authenticate.admin(request);
  return null;
};

export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;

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
          availability:
            variant.inventoryQuantity > 0 ? "in_stock" : "out_of_stock",
        });
      }
    }

    // 3. Build XML string
    const itemsXml = mappedVariants.map(buildItemXml);
    const feedXml = buildFeedXml(shop, itemsXml);

    // 4. Write file to public/feeds/{shop}.xml
    const feedDir = join(process.cwd(), "public", "feeds");
    await mkdir(feedDir, { recursive: true });

    const fileName = `${shop}.xml`;
    const filePath = join(feedDir, fileName);
    await writeFile(filePath, feedXml, "utf-8");

    const feedUrl = `/feeds/${fileName}`;
    console.log(
      `[Google Feed] Written ${mappedVariants.length} variants → ${filePath}`
    );

    // 5. Return success to UI
    return json({
      success: true,
      feedUrl,
      variantCount: mappedVariants.length,
      message: `Feed generated with ${mappedVariants.length} variants.`,
    });
  } catch (error) {
    console.error("[Google Feed] Error generating feed:", error);
    return json(
      {
        success: false,
        message: `Failed to generate feed: ${error.message}`,
      },
      { status: 500 }
    );
  }
};

// ---------------------------------------------------------------------------
// React UI
// ---------------------------------------------------------------------------

export default function Index() {
  const submit = useSubmit();
  const actionData = useActionData();

  const generateFeed = () => submit({}, { method: "post" });

  return (
    <Page title="Google Feed — Dashboard">
      <BlockStack gap="500">
        <Layout>
          <Layout.Section>
            <BlockStack gap="400">
              {actionData?.success && (
                <Banner title="Feed Generated Successfully" tone="success">
                  <BlockStack gap="200">
                    <Text as="p">{actionData.message}</Text>
                    <Text as="p">
                      Feed URL:{" "}
                      <Link url={actionData.feedUrl} target="_blank">
                        {actionData.feedUrl}
                      </Link>
                    </Text>
                  </BlockStack>
                </Banner>
              )}

              {actionData?.success === false && (
                <Banner title="Feed Generation Failed" tone="critical">
                  <Text as="p">{actionData.message}</Text>
                </Banner>
              )}

              <Card>
                <BlockStack gap="500">
                  <BlockStack gap="200">
                    <Text as="h2" variant="headingMd">
                      Product Feed Generator
                    </Text>
                    <Text variant="bodyMd" as="p">
                      Generate an isolated XML product feed for your store. The
                      feed includes product and inventory data formatted for
                      Google Merchant Center.
                    </Text>
                  </BlockStack>
                  <InlineStack gap="300">
                    <Button onClick={generateFeed} variant="primary">
                      Generate Feed
                    </Button>
                  </InlineStack>
                </BlockStack>
              </Card>
            </BlockStack>
          </Layout.Section>

          <Layout.Section variant="oneThird">
            <Card>
              <BlockStack gap="200">
                <Text as="h2" variant="headingMd">
                  App Information
                </Text>
                <BlockStack gap="200">
                  <Text as="p" variant="bodyMd">
                    Each merchant's feed is completely isolated and stored
                    locally on the server.
                  </Text>
                  <List>
                    <List.Item>Local File Storage</List.Item>
                    <List.Item>Prisma &amp; SQLite Backend</List.Item>
                    <List.Item>Dynamic Currency Detection</List.Item>
                  </List>
                </BlockStack>
              </BlockStack>
            </Card>
          </Layout.Section>
        </Layout>
      </BlockStack>
    </Page>
  );
}
