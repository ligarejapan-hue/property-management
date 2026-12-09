import { handleSharePhoto } from "@/lib/photo-share/public-handlers";

type Ctx = { params: Promise<{ token: string; n: string }> };

/** 写真の共有リンク: 一覧の小さな写真(位置情報を外したもの)。 */
export async function GET(req: Request, { params }: Ctx) {
  const { token, n } = await params;
  return handleSharePhoto(req, token, n, "t");
}
