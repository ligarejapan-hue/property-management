import { handleRoomShareFile } from "@/lib/rooms/share-public";

type Ctx = { params: Promise<{ token: string; fileId: string }> };

/** 間取り・3D の公開リンク: ファイル本体(写真・間取り図は記録を外したもの・動画と 3D は少しずつ流す)。 */
export async function GET(req: Request, { params }: Ctx) {
  const { token, fileId } = await params;
  return handleRoomShareFile(req, token, fileId, "f");
}
