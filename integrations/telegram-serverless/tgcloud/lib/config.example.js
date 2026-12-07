/**
 * Private configuration template for M31A Telegram Serverless.
 *
 * Copy this file to `tgcloud/lib/config.js` (which is gitignored) and fill in
 * your local gateway's public HTTPS URL and generated gateway secret before
 * deploying with `npx tgcloud push`.
 *
 * Never commit `tgcloud/lib/config.js` or real credentials.
 */

export const GATEWAY_URL = 'https://replace-with-your-gateway.example.com';
export const GATEWAY_SECRET = 'REPLACE_WITH_GATEWAY_SECRET';
export const REQUEST_TIMEOUT_MS = 12000;
