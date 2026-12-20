import type { Metadata } from 'next'
import '@/components/wallet-practice/wallet.css'
import { WalletPracticePage } from '@/components/wallet-practice/WalletPracticePage'
import { SITE_NAME } from '@/lib/seo/siteMetadata'

export const metadata: Metadata = {
  title: `Wallet practice · ${SITE_NAME}`,
}

export default WalletPracticePage
