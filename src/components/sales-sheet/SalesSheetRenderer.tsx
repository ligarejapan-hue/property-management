import type { CSSProperties } from "react";
import type {
  SalesSheetDocument,
  SalesSheetElement,
  TextElement,
  ImageElement,
  TableElement,
  BadgeElement,
  ShapeElement,
  QrElement,
} from "@/lib/sales-sheet/document-schema";
import { parseSalesSheetDocument } from "@/lib/sales-sheet/document-schema";
import { sanitizeCssValue } from "@/lib/sales-sheet/css-safety";
import { tableCellStyle } from "@/lib/sales-sheet/table-cell-style";

const mm = (v: number) => `${v}mm`;

function boxStyle(el: SalesSheetElement): CSSProperties {
  return {
    position: "absolute",
    left: mm(el.x),
    top: mm(el.y),
    width: mm(el.w),
    height: mm(el.h),
    zIndex: el.z,
    overflow: "hidden",
    boxSizing: "border-box",
  };
}

function TextEl({ el }: { el: TextElement }) {
  const s = el.style;
  const style: CSSProperties = {
    ...boxStyle(el),
    fontSize: s.fontSizePt ? `${s.fontSizePt}pt` : undefined,
    fontFamily: s.fontFamily ? sanitizeCssValue(s.fontFamily) : undefined,
    color: s.color ? sanitizeCssValue(s.color) : undefined,
    fontWeight: s.bold ? 700 : undefined,
    fontStyle: s.italic ? "italic" : undefined,
    textDecoration: s.underline ? "underline" : undefined,
    textAlign: s.align,
    lineHeight: s.lineHeight,
    whiteSpace: "pre-wrap",
  };
  return <div style={style}>{el.content}</div>;
}

function ImageEl({ el }: { el: ImageElement }) {
  // 焦点位置(%)。数値のみ由来ゆえ注入不可。未指定は中央（object-position 省略）。
  const objectPosition =
    el.focalX !== undefined || el.focalY !== undefined
      ? `${el.focalX ?? 50}% ${el.focalY ?? 50}%`
      : undefined;
  return (
    <div style={{ ...boxStyle(el), borderRadius: el.radiusMm ? mm(el.radiusMm) : undefined }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={el.src}
        alt={el.alt ?? ""}
        style={{ width: "100%", height: "100%", objectFit: el.fit, objectPosition, display: "block" }}
      />
    </div>
  );
}

function TableEl({ el }: { el: TableElement }) {
  const s = el.style;
  const safeLabelColor = s.labelColor ? sanitizeCssValue(s.labelColor) : undefined;
  const safeValueColor = s.valueColor ? sanitizeCssValue(s.valueColor) : undefined;
  const table = (
    <table
      style={
        s.borderless
          ? {
              width: "100%",
              // fillHeight の表(主要表)だけ枠の底まで伸ばす。render-html.ts と対。
              ...(s.fillHeight ? { height: "100%" } : {}),
              borderCollapse: "collapse",
              tableLayout: "fixed",
              fontSize: s.fontSizePt ? `${s.fontSizePt}pt` : undefined,
            }
          : {
              ...boxStyle(el),
              borderCollapse: "collapse",
              tableLayout: "fixed",
              fontSize: s.fontSizePt ? `${s.fontSizePt}pt` : undefined,
            }
      }
    >
      <tbody>
        {el.rows.map((r, i) => {
          const c = tableCellStyle(s, i);
          const border = c.border ?? undefined;
          const background = c.background ?? undefined;
          return (
            <tr key={i}>
              <td style={{ border, color: safeLabelColor, padding: c.padding, width: "32%", fontWeight: 600, verticalAlign: "top", background }}>
                {r.label}
              </td>
              <td style={{ border, color: safeValueColor, padding: c.padding, verticalAlign: "top", background }}>
                {r.value}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
  // borderless: 箱サイズは外側の <div>(boxStyle)が持ち、<table> は width:100% のみ
  // (height を持たせるとブラウザが余白を行へ均等配分してしまうため・[Fix round 1])。
  // borderless で無い(旧ひな型)表は従来どおり <table> 自身が箱サイズを持つ(後方互換)。
  // data-sheet-table: 編集画面が描画後の実寸を測って「入りきっていない表」を
  // 判定するための目印(仕様書 §4.8・F2)。overflow:hidden で実際に切り取る
  // borderless の外枠 div にだけ付ける。
  return s.borderless ? (
    <div data-sheet-table={el.id} style={boxStyle(el)}>
      {table}
    </div>
  ) : (
    table
  );
}

function BadgeEl({ el }: { el: BadgeElement }) {
  const radius = el.shape === "pill" ? "999px" : el.shape === "rounded" ? "2mm" : "0";
  const style: CSSProperties = {
    ...boxStyle(el),
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    background: sanitizeCssValue(el.bg),
    color: sanitizeCssValue(el.fg),
    borderRadius: radius,
    fontWeight: 700,
    fontSize: el.fontSizePt ? `${el.fontSizePt}pt` : undefined,
    clipPath: el.shape === "ribbon" ? "polygon(0 0,100% 0,92% 50%,100% 100%,0 100%)" : undefined,
  };
  return <div style={style}>{el.label}</div>;
}

function ShapeEl({ el }: { el: ShapeElement }) {
  const safeStroke = el.stroke ? sanitizeCssValue(el.stroke) : undefined;
  const safeFill = el.fill ? sanitizeCssValue(el.fill) : undefined;
  if (el.shape === "line") {
    return (
      <div
        style={{ ...boxStyle(el), background: safeStroke ?? "#000000", height: el.strokeWidthMm ? mm(el.strokeWidthMm) : "0.3mm" }}
      />
    );
  }
  return (
    <div
      style={{
        ...boxStyle(el),
        background: safeFill,
        border: safeStroke ? `${el.strokeWidthMm ?? 0.3}mm solid ${safeStroke}` : undefined,
        borderRadius: el.radiusMm ? mm(el.radiusMm) : undefined,
      }}
    />
  );
}

function QrEl({ el }: { el: QrElement }) {
  return (
    <div style={boxStyle(el)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={el.dataUrl} alt="QR" style={{ width: "100%", height: "100%", display: "block" }} />
    </div>
  );
}

function ElementView({ el }: { el: SalesSheetElement }) {
  switch (el.type) {
    case "text":
      return <TextEl el={el} />;
    case "image":
      return <ImageEl el={el} />;
    case "table":
      return <TableEl el={el} />;
    case "badge":
      return <BadgeEl el={el} />;
    case "shape":
      return <ShapeEl el={el} />;
    case "qr":
      return <QrEl el={el} />;
  }
}

export function SalesSheetRenderer({ document }: { document: SalesSheetDocument }) {
  const doc = parseSalesSheetDocument(document);
  const pageStyle: CSSProperties = {
    position: "relative",
    // Establish a stacking context so element z-indices are scoped to the page:
    // a stray negative z then paints above the page background (between background
    // and content) instead of disappearing behind it. Defense-in-depth alongside
    // the non-negative z guards in editor-document (sendToBack / setZ).
    isolation: "isolate",
    width: mm(doc.page.width),
    height: mm(doc.page.height),
    background: "#ffffff",
    fontFamily: sanitizeCssValue(doc.theme.fontFamily),
    // ⚠行の高さは PDF(render-html.ts=指定なし=normal)と同じにする(2026-12-12 実機確認)。
    //   指定しないとアプリ全体の 1.5(Tailwind の基本の設定)を受け継ぎ、編集画面だけ
    //   表の行が高くなって、PDF では収まる主要表に「表の文字が入りきっていません」が出た。
    lineHeight: "normal",
    overflow: "hidden",
  };
  return (
    // 見た目の設定(2026-10-31): 画面の中に直接描く「紙」。どの色テーマでもスタンダードの色(globals.css .paper-sheet)。
    <div data-sales-sheet-page className="paper-sheet" style={pageStyle}>
      {doc.elements.map((el) => (
        <ElementView key={el.id} el={el} />
      ))}
    </div>
  );
}

export default SalesSheetRenderer;
