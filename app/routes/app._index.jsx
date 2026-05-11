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
  InlineStack,
  Banner
} from "@shopify/polaris";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }) => {
  await authenticate.admin(request);
  return null;
};

const PRODUCTS_QUERY = `
  query getProductsForFeed($first: Int!) {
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

export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;

  try {
    const response = await admin.graphql(PRODUCTS_QUERY, {
      variables: {
        first: 250
      }
    });

    const responseJson = await response.json();
    const products = responseJson.data.products.edges;

    const mappedVariants = [];

    // Loop through each product and flatten its variants into the array
    for (const { node: product } of products) {
      // 1. Metafield URL Fallback Logic
      const productLink = product.googleUrlMetafield?.value || `https://${shop}/products/${product.handle}`;
      
      // 2. Safely grab the first image URL if it exists
      const imageUrl = product.images.edges.length > 0 ? product.images.edges[0].node.url : null;

      // 3. Map each variant
      for (const { node: variant } of product.variants.edges) {
        mappedVariants.push({
          id: variant.id,
          title: product.title,
          description: product.descriptionHtml,
          vendor: product.vendor,
          link: productLink,
          imageUrl: imageUrl,
          price: variant.price,
          sku: variant.sku,
          barcode: variant.barcode,
          availability: variant.inventoryQuantity > 0 ? 'in_stock' : 'out_of_stock'
        });
      }
    }

    console.log(`Successfully fetched and mapped ${mappedVariants.length} variants.`);

    const timestamp = new Date().toISOString();

    return json({
      success: true,
      message: `Data extracted successfully! Mapped ${mappedVariants.length} variants at ${timestamp}. XML generation pending Module 3.`
    });
  } catch (error) {
    console.error("Error generating feed data:", error);
    return json({
      success: false,
      message: "Failed to extract product data."
    }, { status: 500 });
  }
};

export default function Index() {
  const submit = useSubmit();
  const actionData = useActionData();

  const generateFeed = () => submit({}, { method: "post" });

  return (
    <Page title="Google Feed - Dashboard">
      <BlockStack gap="500">
        <Layout>
          <Layout.Section>
            <BlockStack gap="400">
              {actionData?.success && (
                <Banner title="Extraction Successful" tone="success">
                  <Text as="p">
                    {actionData.message}
                  </Text>
                </Banner>
              )}
              {actionData?.success === false && (
                <Banner title="Extraction Failed" tone="critical">
                  <Text as="p">
                    {actionData.message}
                  </Text>
                </Banner>
              )}

              <Card>
                <BlockStack gap="500">
                  <BlockStack gap="200">
                    <Text as="h2" variant="headingMd">
                      Product Feed Generator
                    </Text>
                    <Text variant="bodyMd" as="p">
                      Generate an isolated XML product feed for your store. The feed includes product and inventory data.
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
                    This multi-tenant app ensures that each merchant's data and feed is completely isolated.
                  </Text>
                  <List>
                    <List.Item>Local Storage Strategy</List.Item>
                    <List.Item>Prisma & SQLite Backend</List.Item>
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
