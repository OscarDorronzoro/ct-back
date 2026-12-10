import crypto from 'crypto';

// The API key of a gateway: shown once, when it is generated. Only its hash is stored.
export function generateApiKey() {
  return `ctgw_${crypto.randomBytes(32).toString('base64url')}`;
}

export function hashApiKey(apiKey) {
  return crypto
    .createHash('sha256')
    .update(apiKey)
    .digest('hex');
}
