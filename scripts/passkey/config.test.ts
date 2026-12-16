/**
 * Where passkeys may be made (convex/lib/passkey/config.ts): local, preview
 * and production settings.
 */
import { describe, expect, it } from 'vitest'
import {
  originAllowed,
  passkeyConfig,
  rpIdFor,
} from '../../convex/lib/passkey/config'

describe('passkey config', () => {
  it('uses localhost for a local or unset site, any local port', () => {
    for (const env of [
      {},
      { SITE_URL: 'http://localhost:4510' },
      // A site served on the loopback address still uses localhost.
      { SITE_URL: 'http://127.0.0.1:4515' },
    ]) {
      const cfg = passkeyConfig(env)
      expect(cfg.rpId).toBe('localhost')
      expect(originAllowed(cfg, 'http://localhost:4511')).toBe(true)
      expect(originAllowed(cfg, 'https://quilltip.me')).toBe(false)
    }
  })

  it('never takes an unset site as local on a cloud deployment', () => {
    expect(() =>
      passkeyConfig({
        CONVEX_CLOUD_URL: 'https://tacit-salmon-216.convex.cloud',
      })
    ).toThrow('SITE_URL is not set on this deployment.')
    // A local backend reports its own address: still local.
    const local = passkeyConfig({ CONVEX_CLOUD_URL: 'http://127.0.0.1:4511' })
    expect(local.rpId).toBe('localhost')
  })

  it('binds production to its own host and origins', () => {
    const cfg = passkeyConfig({
      SITE_URL: 'https://quilltip.me',
      PASSKEY_RP_ID: 'quilltip.me',
      PASSKEY_ORIGINS: 'https://www.quilltip.me',
    })
    expect(cfg.rpId).toBe('quilltip.me')
    expect(originAllowed(cfg, 'https://quilltip.me')).toBe(true)
    expect(originAllowed(cfg, 'https://www.quilltip.me')).toBe(true)
    // A preview, a lookalike and a local page are refused.
    expect(originAllowed(cfg, 'https://quilltip-git-x.vercel.app')).toBe(false)
    expect(originAllowed(cfg, 'https://quilltip.me.evil.example')).toBe(false)
    expect(originAllowed(cfg, 'http://localhost:3000')).toBe(false)
  })

  it('defaults the relying party to the site host', () => {
    expect(passkeyConfig({ SITE_URL: 'https://quilltip.me' }).rpId).toBe(
      'quilltip.me'
    )
  })

  it('refuses an origin outside the relying party, or not https', () => {
    expect(() =>
      passkeyConfig({
        SITE_URL: 'https://quilltip.me',
        PASSKEY_ORIGINS: 'https://preview.vercel.app',
      })
    ).toThrow(/not on quilltip.me/)
    expect(() =>
      passkeyConfig({
        SITE_URL: 'https://quilltip.me',
        PASSKEY_ORIGINS: 'http://quilltip.me',
      })
    ).toThrow(/not https/)
    expect(() =>
      passkeyConfig({
        SITE_URL: 'http://localhost:3000',
        PASSKEY_RP_ID: 'quilltip.me',
      })
    ).toThrow(/localhost/)
  })

  it('lets a preview deployment use only its own host', () => {
    const cfg = passkeyConfig({ SITE_URL: 'https://quilltip-git-x.vercel.app' })
    expect(cfg.rpId).toBe('quilltip-git-x.vercel.app')
    expect(originAllowed(cfg, 'https://quilltip.me')).toBe(false)
  })

  it('serves listed preview origins as their own relying party', () => {
    const preview = 'https://quilltip-git-x.vercel.app'
    const cfg = passkeyConfig({
      SITE_URL: 'https://www.quilltip.me',
      PASSKEY_RP_ID: 'quilltip.me',
      PASSKEY_ORIGINS: 'https://quilltip.me',
      PASSKEY_PREVIEW_ORIGINS: ` ${preview}/ `,
    })
    expect(cfg.rpId).toBe('quilltip.me')
    expect(originAllowed(cfg, 'https://www.quilltip.me')).toBe(true)
    expect(rpIdFor(cfg, 'https://www.quilltip.me')).toBe('quilltip.me')
    expect(rpIdFor(cfg, 'https://quilltip.me')).toBe('quilltip.me')
    expect(originAllowed(cfg, preview)).toBe(true)
    expect(rpIdFor(cfg, preview)).toBe('quilltip-git-x.vercel.app')
    // Another preview host is still refused.
    expect(originAllowed(cfg, 'https://quilltip-git-y.vercel.app')).toBe(false)
    // Without the setting, nothing changes.
    expect(passkeyConfig({ SITE_URL: 'https://quilltip.me' }).previews).toEqual(
      []
    )
  })

  it('refuses a preview origin that is not https, local or listed twice', () => {
    const site = { SITE_URL: 'https://quilltip.me' }
    expect(() =>
      passkeyConfig({ ...site, PASSKEY_PREVIEW_ORIGINS: 'http://x.vercel.app' })
    ).toThrow(/not https/)
    expect(() =>
      passkeyConfig({ ...site, PASSKEY_PREVIEW_ORIGINS: 'not an origin' })
    ).toThrow(/PASSKEY_PREVIEW_ORIGINS/)
    expect(() =>
      passkeyConfig({
        ...site,
        PASSKEY_PREVIEW_ORIGINS: 'https://quilltip.me',
      })
    ).toThrow(/listed twice/)
    expect(() =>
      passkeyConfig({
        SITE_URL: 'http://localhost:3000',
        PASSKEY_PREVIEW_ORIGINS: 'https://x.vercel.app',
      })
    ).toThrow(/no preview origins/)
  })
})
