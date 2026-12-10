import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

function deriveKey() {
  const secret = process.env.BETTER_AUTH_SECRET
  if (!secret || secret.length < 32) throw new Error('BETTER_AUTH_SECRET is required for webhook secret encryption.')
  return Buffer.from(hkdfSync(
    'sha256',
    Buffer.from(secret, 'utf8'),
    Buffer.from('shiftsgarden', 'utf8'),
    Buffer.from('webhook-secret-encryption/v1', 'utf8'),
    32,
  ))
}

export function encryptWebhookSecret(secret: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', deriveKey(), iv)
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `1.${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`
}

export function decryptWebhookSecret(value: string) {
  const [version, ivPart, tagPart, ciphertextPart] = value.split('.')
  if (version !== '1' || !ivPart || !tagPart || !ciphertextPart) throw new Error('Unsupported webhook secret version.')
  const decipher = createDecipheriv('aes-256-gcm', deriveKey(), Buffer.from(ivPart, 'base64url'))
  decipher.setAuthTag(Buffer.from(tagPart, 'base64url'))
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextPart, 'base64url')),
    decipher.final(),
  ]).toString('utf8')
}
