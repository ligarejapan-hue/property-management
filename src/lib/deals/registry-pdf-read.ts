import { getStorage } from "@/lib/storage";
import { extractTextFromPdf } from "@/lib/pdf-extract";

/** 添付の謄本 PDF を読む。読めない・文字が無いときは null(例外の中身は出さない)。 */
export async function readRegistryPdf(fileUrl: string): Promise<{ body: Buffer; text: string } | null> {
  try {
    // 保存場所の鍵が壊れている・読めないときも「読めない」扱い(例外の中身は出さない)。
    const storage = getStorage();
    const key = storage.keyFromUrl(fileUrl);
    const file = key ? await storage.read(key) : null;
    if (!file) return null;
    const text = await extractTextFromPdf(file.body);
    return text.trim() ? { body: file.body, text } : null;
  } catch {
    return null;
  }
}
