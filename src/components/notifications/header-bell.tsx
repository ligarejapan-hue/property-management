"use client";

/**
 * 右上のベルの結線(通知 段階1)。見た目は `components/ui/notification-panel.tsx`。
 * 画面の動きの改善 P7(M44・2026-12-23): 開いただけでは既読にしない。押した通知だけを既読にして
 * 件数を減らし、読んだものは薄く出す。開く画面が無い通知は、押しても一覧を閉じない(その場で薄くなる)。
 */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  BellButton,
  NotificationPanel,
  type NotificationPanelItem,
} from "@/components/ui/notification-panel";
import { unreadNoticeCount, type Notice } from "@/lib/notifications/notice-store";
import { useNotices } from "./notice-provider";

function formatMeta(n: Notice, now: Date): string {
  const d = new Date(n.at);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const sameDay = d.toDateString() === now.toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const day = sameDay ? hm : d.toDateString() === yesterday.toDateString() ? `昨日 ${hm}` : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
  return n.context ? `${n.context} ・ ${day}` : day;
}

const PANEL_LOOK: Record<Notice["kind"], Pick<NotificationPanelItem, "icon" | "tone">> = {
  edit_lock_warn: { icon: "clock", tone: "amber" },
  edit_lock_lost: { icon: "unlock", tone: "red" },
  idle_logout_warn: { icon: "logout", tone: "amber" },
  next_action: { icon: "calendar", tone: "amber" },
  inquiry_new: { icon: "inbox", tone: "indigo" },
  registry_job_done: { icon: "file", tone: "green" },
  drive_sync_failed: { icon: "file", tone: "red" },
  deal_schedule: { icon: "calendar", tone: "amber" },
};

export function toPanelItem(n: Notice, now: Date): NotificationPanelItem {
  return {
    id: n.id,
    ...PANEL_LOOK[n.kind],
    message: n.message,
    meta: formatMeta(n, now),
    unread: !n.read,
    href: n.url,
  };
}

function isSmartphone(): boolean {
  return typeof navigator !== "undefined" && /iPhone|Android.+Mobile/i.test(navigator.userAgent);
}

export function HeaderBell() {
  const { notices, markAllRead, markRead, permission, requestPermission, push, setDeviceScope } = useNotices();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
  };

  const now = new Date();
  const items = notices.map((n) => toPanelItem(n, now));

  return (
    <div ref={wrapRef} className="relative">
      <BellButton unreadCount={unreadNoticeCount(notices)} open={open} onClick={toggle} />
      {open && (
        <NotificationPanel
          items={items}
          permission={permission}
          push={push}
          onDeviceScopeChange={(scope) => void setDeviceScope(scope)}
          deviceLabel={isSmartphone() ? "このスマホ" : "この PC"}
          requesting={requesting}
          onMarkAllRead={markAllRead}
          onItemClick={(item) => {
            markRead(item.id);
            if (!item.href) return;
            setOpen(false);
            if (item.href && item.href !== window.location.pathname) router.push(item.href);
          }}
          onRequestPermission={async () => {
            setRequesting(true);
            try {
              await requestPermission();
            } finally {
              setRequesting(false);
            }
          }}
        />
      )}
    </div>
  );
}
