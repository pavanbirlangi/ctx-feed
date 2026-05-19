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
import { generateFeed, ensureMetafields } from "../lib/feed.server";

export const loader = async ({ request }) => {
  const { admin } = await authenticate.admin(request);

  // Ensure metafield definitions exist on first load
  await ensureMetafields(admin);

  return null;
};

export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const result = await generateFeed(session.shop, admin);

  if (result.success) {
    return json(result);
  }

  return json(result, { status: 500 });
};

export default function Index() {
  const submit = useSubmit();
  const actionData = useActionData();

  const generateFeedAction = () => submit({}, { method: "post" });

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
                    <Button onClick={generateFeedAction} variant="primary">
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
                  {/* <Text as="p" variant="bodyMd">
                    Each merchant's feed is completely isolated and stored
                    locally on the server.
                  </Text> */}
                  <List>
                    {/* <List.Item>Automatic sync via webhooks</List.Item>
                    <List.Item>Local file storage</List.Item> */}
                    <List.Item>Dynamic currency detection</List.Item>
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
