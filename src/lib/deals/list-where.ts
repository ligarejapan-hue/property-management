import { z } from "zod";
import type { Prisma } from "@/generated/prisma";
import { containsVariants, searchVariants } from "@/lib/notation";
import { DEAL_BUSINESS_TYPES, DEAL_STATUSES } from "./constants";

/** 取引の一覧の絞り込み(一覧と「Excel で保存」で同じ決まりを使う)。 */
export const dealListFilterSchema = z.object({
  status: z.enum(DEAL_STATUSES).optional(),
  businessType: z.enum(DEAL_BUSINESS_TYPES).optional(),
  assignee: z.union([z.literal("me"), z.string().uuid()]).optional(),
  q: z.string().trim().min(1).max(100).optional(),
});
export type DealListFilter = z.output<typeof dealListFilterSchema>;

/** 空の値は「指定なし」として読む。 */
export const dealListParams = (sp: URLSearchParams) => Object.fromEntries([...sp.entries()].filter(([, v]) => v.trim() !== ""));

export function dealListWhere(query: DealListFilter, sessionId: string): Prisma.DealWhereInput {
  return {
    ...(query.status ? { status: query.status } : {}),
    ...(query.businessType ? { businessType: query.businessType } : {}),
    ...(query.assignee ? { assigneeId: query.assignee === "me" ? sessionId : query.assignee } : {}),
    ...(query.q
      ? {
          OR: [
            ...containsVariants("name", query.q, "insensitive"),
            { dealNo: { contains: query.q } },
            ...searchVariants(query.q).map((v) => ({ propertySnapshot: { path: ["buildingName"], string_contains: v, mode: "insensitive" as const } })),
            ...searchVariants(query.q).map((v) => ({ propertySnapshot: { path: ["address"], string_contains: v, mode: "insensitive" as const } })),
          ],
        }
      : {}),
  };
}
