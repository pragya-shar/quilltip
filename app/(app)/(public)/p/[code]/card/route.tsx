import { shareCardResponse } from '@/components/read/ShareCardImage'

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ code: string }> }
) {
  return shareCardResponse((await params).code, 'portrait')
}
