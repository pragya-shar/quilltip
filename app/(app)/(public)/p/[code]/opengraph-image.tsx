import { shareCardResponse } from '@/components/read/ShareCardImage'

export const dynamic = 'force-dynamic'

export default async function OpenGraphImage({
  params,
}: {
  params: Promise<{ code: string }>
}) {
  return shareCardResponse((await params).code, 'preview')
}
