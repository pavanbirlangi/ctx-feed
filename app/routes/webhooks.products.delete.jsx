import { authenticate, unauthenticated } from "../shopify.server";
import { generateFeed } from "../lib/feed.server";

export const action = async ({ request }) => {
  const { shop, topic } = await authenticate.webhook(request);

  console.log(`[Google Feed] Webhook: ${topic} for ${shop}`);

  try {
    const { admin } = await unauthenticated.admin(shop);
    const result = await generateFeed(shop, admin);

    console.log(
      `[Google Feed] Regenerated feed after product deletion for ${shop}: ${result.variantCount} variants`
    );
  } catch (error) {
    console.error(
      `[Google Feed] Webhook handler failed for ${shop}:`,
      error.message
    );
  }

  return new Response();
};
