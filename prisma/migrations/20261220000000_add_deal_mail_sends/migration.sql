-- 取引の書類タブから送ったメールの記録(2026-12-20 発注者承認)。表を2つ足すだけ(本文は残さない)。
CREATE TABLE "deal_mail_sends" (
    "id" UUID NOT NULL,
    "deal_id" UUID NOT NULL,
    "sent_by_id" UUID NOT NULL,
    "subject" TEXT NOT NULL,
    "sender_mode" TEXT NOT NULL,
    "attachments" JSONB NOT NULL,
    "total_size" INTEGER NOT NULL,
    "client_token" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "deal_mail_sends_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "deal_mail_sends_deal_id_fkey" FOREIGN KEY ("deal_id") REFERENCES "deals"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "deal_mail_sends_sent_by_id_fkey" FOREIGN KEY ("sent_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "deal_mail_sends_sent_by_id_client_token_key" ON "deal_mail_sends"("sent_by_id", "client_token");
CREATE INDEX "deal_mail_sends_deal_id_created_at_idx" ON "deal_mail_sends"("deal_id", "created_at");

CREATE TABLE "deal_mail_send_recipients" (
    "id" UUID NOT NULL,
    "send_id" UUID NOT NULL,
    "to_address" TEXT NOT NULL,
    "is_self_copy" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL,
    "result" "MaterialSendResult" NOT NULL DEFAULT 'sending',
    "error_code" TEXT,
    "finished_at" TIMESTAMP(3),
    CONSTRAINT "deal_mail_send_recipients_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "deal_mail_send_recipients_send_id_fkey" FOREIGN KEY ("send_id") REFERENCES "deal_mail_sends"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "deal_mail_send_recipients_send_id_sort_order_idx" ON "deal_mail_send_recipients"("send_id", "sort_order");
CREATE INDEX "deal_mail_send_recipients_to_address_idx" ON "deal_mail_send_recipients"("to_address");
