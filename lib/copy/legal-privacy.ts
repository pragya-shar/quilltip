import { LEGAL_CONTACT_EMAIL, type LegalSection } from '@/lib/copy/legal-shared'
import { TESTNET_PRACTICE_NOTE } from '@/lib/copy/network-status'

/** The day the text below last changed on the site. */
export const privacyLastUpdated = 'December 30, 2026'

export const privacySections: LegalSection[] = [
  {
    id: 'introduction',
    title: '1. Introduction',
    paragraphs: [
      'This Privacy Policy explains how Quilltip ("Quilltip," "we," "us," or "our") collects, uses, and shares information when you use our website, applications, and related services (collectively, the "Service").',
      'By using the Service, you agree to the practices described here. Please also read our Terms of Service.',
    ],
  },
  {
    id: 'information-we-collect',
    title: '2. Information we collect',
    paragraphs: [
      'Account information: When you register, we collect information such as your email address, username, password (stored in hashed form through our authentication provider), and optional display name.',
      'Profile information: You can add a bio, a profile photo and up to four links to your public profile. You can also connect a Stellar wallet to receive tips.',
      'Content and activity: We store articles, drafts, highlights, tips, and related metadata you create or interact with on the Service.',
      'When you’re signed in, we upload pictures you choose for an article right away. Anyone with the picture’s link can open it, even while the article is a draft. The file can stay available after you remove the picture or delete the draft.',
      'Wallet and blockchain data: When you connect a wallet or send tips, we process public blockchain addresses and transaction-related data needed to display balances, history, and withdrawals. On-chain transactions are public by nature.',
      'We store your passkey’s public key, identifier and technical details about how it works and whether it’s backed up. The public key and identifier are visible on Stellar testnet when you create a passkey account. We never receive your private key, face or fingerprint.',
      TESTNET_PRACTICE_NOTE,
      'Study volunteers: If you volunteer for a study on our Contact page, we keep your email, whether you want to read or write, your phone type and your permission for up to 90 days, and use them only to arrange that study. Email support@quilltip.me to have them deleted sooner.',
      'Technical data: We automatically collect information such as device type, browser, IP address, and usage logs to secure and operate the Service.',
    ],
  },
  {
    id: 'how-we-use',
    title: '3. How we use information',
    paragraphs: [
      'We use collected information to provide and improve the Service, authenticate users, publish and display content, process tips and withdrawals on testnet, prevent abuse, respond to support requests, and comply with legal obligations.',
      'With your permission, we may use optional product analytics (see below) to understand and improve the Service.',
    ],
  },
  {
    id: 'sharing',
    title: '4. How we share information',
    paragraphs: [
      'Service providers: We use infrastructure providers (including hosting, database, and authentication services such as Convex) to operate the Service. They process data on our behalf under contractual safeguards.',
      'Blockchain networks: Tips, withdrawals, and NFT activity are recorded on the Stellar network and may be visible to anyone via public explorers.',
      'Decentralized storage: When enabled, article content may be stored on networks such as Arweave, where data may be permanent and publicly accessible.',
      'Analytics: Optional product analytics runs only with your permission; see "Optional product analytics" below.',
      'Legal requirements: We may disclose information if required by law, court order, or to protect the rights, safety, and security of Quilltip, our users, or others.',
    ],
  },
  {
    id: 'cookies',
    title: '5. Cookies and session data',
    paragraphs: [
      'We use cookies and similar technologies to keep you signed in, remember preferences, secure the Service and, only if you allow optional product analytics, store a random analytics identifier in your browser. You can control cookies through your browser settings, but disabling them may limit functionality.',
      'Drafts you write before you sign in are kept in this browser, on this device.',
      'Quilltip keeps drafts in this browser. Anyone using this browser can open a draft started without signing in until it is added to an account or published. If you change such a draft while signed in, the original stays in this browser as it was, and anyone using this browser can still open it, even after you add or publish your version. Quilltip shows your changed version here only when you are signed in to that account. After you publish it, anyone can read it. A Quilltip page that was open before December 30, 2026 must be reloaded for this. Signing out normally removes copies saved in full to your account. A copy can stay if another account signs in before sign-out finishes, or if something in it is saved only in this browser. Quilltip then shows it only when you sign in to that account again.',
      'If you save a first tip, this browser keeps a short note: a random number for that tip, when it ends, and whether you have signed out since. With it, the tip can still be dropped after you sign out without a connection. The note stays in this browser after you sign out. We remove it once the tip was sent, was dropped or has ended, at the latest when you next open Quilltip here with a connection.',
    ],
  },
  {
    id: 'retention',
    title: '6. Data retention',
    paragraphs: [
      'We retain account and content data for as long as your account is active or as needed to provide the Service. We may retain certain records after account closure where required for legal, security, or backup purposes.',
      "When you change or remove your profile photo, we delete the old file, unless you also use it in an article. A copy can stay for a while in a browser that showed it, in another service's link preview, or in a backup.",
      'Blockchain and decentralized storage data may persist indefinitely outside our control even after we delete copies from our systems.',
    ],
  },
  {
    id: 'your-rights',
    title: '7. Your choices and rights',
    paragraphs: [
      'You may update profile information from your account settings. You may request account deletion or data access by contacting us at the email below, subject to legal and operational limitations (including data already on public blockchains).',
      'Depending on where you live, you may have additional rights under applicable privacy laws (such as access, correction, or deletion). We will respond to valid requests in accordance with those laws.',
    ],
  },
  {
    id: 'security',
    title: '8. Security',
    paragraphs: [
      'We implement reasonable technical and organizational measures to protect information. No method of transmission or storage is completely secure; use strong passwords and protect your wallet keys.',
    ],
  },
  {
    id: 'children',
    title: "9. Children's privacy",
    paragraphs: [
      'The Service is not directed to children under 13. We do not knowingly collect personal information from children under 13. If you believe we have done so, contact us and we will take appropriate steps to delete it.',
    ],
  },
  {
    id: 'international',
    title: '10. International users',
    paragraphs: [
      'If you access the Service from outside India, you understand that information may be processed in India or other countries where our providers operate, which may have different data protection rules than your jurisdiction.',
    ],
  },
  {
    id: 'changes',
    title: '11. Changes to this Policy',
    paragraphs: [
      'We may update this Privacy Policy from time to time. We will post the revised policy on this page and update the "Last updated" date. Material changes may also be communicated through the Service where appropriate.',
    ],
  },
  {
    id: 'contact',
    title: '12. Contact',
    paragraphs: [
      `Privacy questions or requests may be sent to ${LEGAL_CONTACT_EMAIL}.`,
    ],
  },
]

/**
 * Dynamic on/off description for the Privacy Policy's optional analytics
 * section, paired with the region label from `lib/analytics/config.ts`.
 */
export function analyticsPrivacyParagraph({
  enabled,
  regionLabel,
}: {
  enabled: boolean
  regionLabel: string
}): string {
  const lead = enabled
    ? 'Product analytics is turned on for this site, and we ask before recording anything. If you allow it, we count visits and record page-speed ratings and ranges on public pages, plus when you send feedback (and which kind you chose) or join the waitlist, recording only the kind of public page (such as an article page, a writer page, or a fixed public page) without individual article links, writer handles, search terms, or other query details, and excluding private account, dashboard, writing, wallet, sign-in, and contact routes. Events go'
    : 'Product analytics is currently turned off on Quilltip. If we turn it on, we will ask before recording anything. If you allow it, we would count visits and record page-speed ratings and ranges on public pages, plus when you send feedback (and which kind you chose) or join the waitlist, recording only the kind of public page (such as an article page, a writer page, or a fixed public page) without individual article links, writer handles, search terms, or other query details, and excluding private account, dashboard, writing, wallet, sign-in, and contact routes. Events would go'
  const retention = enabled
    ? 'PostHog keeps these events for 1 year and then deletes them in monthly cleanups, so an event can stay up to about two months longer. Deleted events stay in backups for about two weeks more.'
    : 'PostHog would keep these events for 1 year and then delete them in monthly cleanups, so an event could stay up to about two months longer. Deleted events would stay in backups for about two weeks more.'
  return `${lead} through Quilltip’s own server to PostHog, hosted in ${regionLabel}, so your IP address is not shared with them. ${retention} If you allow it, this browser stores a random analytics identifier until you turn analytics off or enable Do Not Track or Global Privacy Control. We never include what you write, your name, your email address, or your wallet address. Do Not Track and Global Privacy Control are treated as a refusal.`
}
