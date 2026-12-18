// OpenNext (Cloudflare Workers adapter) configuration. See docs/DEPLOY-CLOUDFLARE.md.
import { defineCloudflareConfig } from '@opennextjs/cloudflare';

// No incremental cache: the dashboard pages are small client-side shells (all data comes from /api at run time)
// and nothing is revalidated, so no cache bucket / KV / Durable Object is needed.
export default defineCloudflareConfig({});
