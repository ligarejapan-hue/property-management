import { Field, SelectBox, inputCls } from "./form-parts";
import {
  PLACE_BANK_PART_MAX, PLACE_KIND_BANK, PLACE_KIND_OTHER, PLACE_OTHER_MAX, placeBlockText, placeKindsFor, placeProblem,
  type PlaceBlock, type PlaceForm,
} from "@/lib/deals/place";

/** 契約場所・決済場所。選ぶ欄+「その他」は場所、「銀行」は銀行名と支店名の手入力の欄を出す。 */
export function DealPlaceField({
  label, allowBank, value, onChange,
}: { label: string; allowBank: boolean; value: PlaceForm; onChange: (v: PlaceForm) => void }) {
  const problem = placeProblem(value);
  return (
    <div className="space-y-2" data-place-field={label}>
      <Field label={label}>
        <SelectBox
          label={label}
          value={value.kind}
          onChange={(kind) => onChange({ ...value, kind })}
          options={placeKindsFor(allowBank).map((k) => ({ value: k, label: k }))}
          allowEmpty
        />
      </Field>
      {value.kind === PLACE_KIND_OTHER && (
        <Field label="場所">
          <input
            value={value.other} onChange={(e) => onChange({ ...value, other: e.target.value })}
            maxLength={PLACE_OTHER_MAX} aria-label={`${label}(場所)`} className={inputCls}
          />
        </Field>
      )}
      {value.kind === PLACE_KIND_BANK && (
        <div className="grid grid-cols-2 gap-2">
          <Field label="銀行名">
            <input
              value={value.bank} onChange={(e) => onChange({ ...value, bank: e.target.value })}
              maxLength={PLACE_BANK_PART_MAX} aria-label={`${label}(銀行名)`} className={inputCls}
            />
          </Field>
          <Field label="支店名">
            <input
              value={value.branch} onChange={(e) => onChange({ ...value, branch: e.target.value })}
              maxLength={PLACE_BANK_PART_MAX} aria-label={`${label}(支店名)`} className={inputCls}
            />
          </Field>
        </div>
      )}
      {problem && <p className="text-xs text-amber-700 dark:text-amber-400">{problem}</p>}
    </div>
  );
}

/** 保存ボタンの横に出す「保存できない理由」。理由が無ければ何も出さない。 */
export function DealPlaceSaveNotice({ blocks }: { blocks: PlaceBlock[] }) {
  const text = placeBlockText(blocks);
  if (!text) return null;
  return <p className="text-sm text-amber-700 dark:text-amber-400" role="status">{text}</p>;
}

/** 最初の足りない欄を画面の中ほどに出し、空の入力欄(無ければ選ぶ欄)にカーソルを置く。 */
export function revealPlaceBlock(root: HTMLElement | null, block: PlaceBlock | undefined) {
  if (!root || !block) return;
  const field = Array.from(root.querySelectorAll<HTMLElement>("[data-place-field]"))
    .find((el) => el.dataset.placeField === block.label);
  if (!field) return;
  field.scrollIntoView({ block: "center", behavior: "smooth" });
  const empty = Array.from(field.querySelectorAll("input")).find((i) => !i.value.trim());
  (empty ?? field.querySelector("select"))?.focus({ preventScroll: true });
}
