import { handleShareZip } from "@/lib/photo-share/public-handlers";

type Ctx = { params: Promise<{ token: string }> };

/** 写真の共有リンク: まとめて保存(ZIP・位置情報を外したもの)。 */
export async function GET(req: Request, { params }: Ctx) {
  return handleShareZip(req, (await params).token);
}
