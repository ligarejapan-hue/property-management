import { handleSharePage } from "@/lib/photo-share/public-handlers";

type Ctx = { params: Promise<{ token: string }> };

/** 写真の共有リンクのページ(ログイン不要・src/lib/photo-share/public-route.ts)。 */
export async function GET(req: Request, { params }: Ctx) {
  return handleSharePage(req, (await params).token);
}
