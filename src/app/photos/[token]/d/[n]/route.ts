import { handleSharePhoto } from "@/lib/photo-share/public-handlers";

type Ctx = { params: Promise<{ token: string; n: string }> };

/** 写真の共有リンク: 1枚を保存(位置情報を外したもの・保存した回数を数える)。 */
export async function GET(req: Request, { params }: Ctx) {
  const { token, n } = await params;
  return handleSharePhoto(req, token, n, "d");
}
