/**
 * 画面で使う一括取得の進め役は1つだけ(M62)。進み具合の画面と右下の小窓(registry-bulk-dock)が同じものを見る。
 */
import {
  cancelRegistryFetchJob,
  fetchRegistryFetchJob,
  processNextRegistryFetchItem,
} from "@/lib/api-client";
import { readSwitchMark } from "@/lib/notifications/notice-store";
import { createBulkRunner, RUNNER_STORAGE_KEY } from "./runner";

function sessionStore() {
  return {
    get: () => {
      try {
        return window.sessionStorage.getItem(RUNNER_STORAGE_KEY);
      } catch {
        return null;
      }
    },
    set: (v: string) => {
      try {
        window.sessionStorage.setItem(RUNNER_STORAGE_KEY, v);
      } catch {
        /* 控えられなくても、このタブを開いている間は進む */
      }
    },
    clear: () => {
      try {
        window.sessionStorage.removeItem(RUNNER_STORAGE_KEY);
      } catch {
        /* 無視 */
      }
    },
  };
}

export const bulkRunner = createBulkRunner({
  processNext: processNextRegistryFetchItem,
  fetchJob: fetchRegistryFetchJob,
  cancel: cancelRegistryFetchJob,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  readMark: readSwitchMark,
  storage: sessionStore(),
});
