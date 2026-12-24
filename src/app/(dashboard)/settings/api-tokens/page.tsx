import { PageHeader } from "@/components/ui/page-header";
import ApiTokenSettings from "@/components/settings/api-token-settings";

// 個人ごとの API トークン(2026-12-25 発注者・iPhone のショートカットから間取り図を送る)。
// だれでも自分の分だけ。入口 = ヘッダーの利用者メニュー・スマホのメニュー。
export default function ApiTokenSettingsPage() {
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="API トークン"
        description="iPhone のショートカットから間取り図(PanoRoom の PDF)を送るときに使う、自分専用の合言葉です。"
      />
      <ApiTokenSettings />
    </div>
  );
}
