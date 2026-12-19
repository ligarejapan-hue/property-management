/**
 * 部屋の入力の確かめ(画面から来る JSON)。純関数。
 */
import { z } from "zod";
import { parseAreaInput } from "./area";
import { ROOM_NAME_MAX } from "./constants";

/** 部屋名: 前後の空白を取る・改行などの制御文字は入れない・40文字まで。空でもよい(あとで入れる)。 */
export const roomNameSchema = z
  .string()
  .transform((s) => s.trim())
  .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), { message: "部屋名に改行などは入れられません" })
  .refine((s) => [...s].length <= ROOM_NAME_MAX, { message: `部屋名は${ROOM_NAME_MAX}文字までです` });

/** 面積: "22.95" のような文字列か null(面積なし)。 */
export const roomAreaSchema = z
  .union([z.string(), z.null()])
  .transform((v, ctx) => {
    if (v === null) return null;
    const parsed = parseAreaInput(v);
    if (!parsed.ok) {
      ctx.addIssue({ code: "custom", message: parsed.error });
      return z.NEVER;
    }
    return parsed.cents;
  });

export const createRoomSchema = z
  .object({
    name: roomNameSchema.optional(),
    areaSqm: roomAreaSchema.optional(),
  })
  .strict();

/**
 * 部屋を直す。
 * - areaSqm: 手で入れた面積(null=面積を消す)→ 「手で入力」になる
 * - areaFromPdf: PDF から読み取った値のどれかを選ぶ → 「PDF から読み取り」になる(読み取った値に戻す も同じ)
 */
export const updateRoomSchema = z
  .object({
    name: roomNameSchema.optional(),
    areaSqm: roomAreaSchema.optional(),
    areaFromPdf: z.string().optional(),
  })
  .strict()
  .refine((b) => !(b.areaSqm !== undefined && b.areaFromPdf !== undefined), {
    message: "面積の指定が2つあります",
  })
  .refine((b) => b.name !== undefined || b.areaSqm !== undefined || b.areaFromPdf !== undefined, {
    message: "直す項目がありません",
  });

export const reorderRoomsSchema = z
  .object({ roomIds: z.array(z.string().uuid().transform((s) => s.toLowerCase())).min(1).max(500) })
  .strict()
  .refine((b) => new Set(b.roomIds).size === b.roomIds.length, { message: "同じ部屋が2回入っています" });

/** 部屋の写真と動画の並び順: 部屋の写真・動画の id を、上からの順に全部。 */
export const reorderMediaSchema = z
  .object({ fileIds: z.array(z.string().uuid().transform((s) => s.toLowerCase())).min(1).max(500) })
  .strict()
  .refine((b) => new Set(b.fileIds).size === b.fileIds.length, { message: "同じ写真・動画が2回入っています" });

/** zod のエラーの最初の文。 */
export function firstIssueMessage(error: z.ZodError): string {
  return error.issues[0]?.message ?? "入力が正しくありません";
}
