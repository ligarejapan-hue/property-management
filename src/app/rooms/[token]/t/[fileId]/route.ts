import { handleRoomShareFile } from "@/lib/rooms/share-public";

type Ctx = { params: Promise<{ token: string; fileId: string }> };

/** 間取り・3D の公開リンク: 一覧の小さな画像(写真・間取り図・記録を外したもの)。 */
export async function GET(req: Request, { params }: Ctx) {
  const { token, fileId } = await params;
  return handleRoomShareFile(req, token, fileId, "t");
}
