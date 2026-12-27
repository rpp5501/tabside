// What a PDF page shows besides its text: form values, comments and link addresses.
import type { RawTextItem } from "./extract-worker.js";

const SECRET = /passw|passcode|\bpin\b|cvv|cvc|security.?code|card.?(?:no|num)|account.?(?:no|num)|routing|\bssn\b|social.?security|tax.?id/i;
const MAX_LINKS = 20; // per page: a list of references can hold hundreds
const clean = (s: unknown) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "");

export function pageNotes(annotations: any[], items: RawTextItem[]): { fields: RawTextItem[]; lines: string[] } {
  const fields: RawTextItem[] = [], lines: string[] = [], links = new Map<string, string>();
  const text = items.filter(i => i.str.trim() && !i.turn);
  for (const a of annotations) {
    const [x1, y1, x2, y2] = a.rect ?? [];
    if (a.subtype === "Widget" && !a.hidden && !a.pushButton && a.fieldType !== "Sig") {
      const value = clean(Array.isArray(a.fieldValue) ? a.fieldValue.join(", ") : a.fieldValue), on = a.checkBox || a.radioButton;
      // The baseline of the text beside the field, so that the value lands on its label's line.
      const middle = (y1 + y2) / 2, beside = text.filter(i => i.y > y1 - 2 && i.y < y2).sort((a, b) => Math.abs(a.y + a.height * 0.35 - middle) - Math.abs(b.y + b.height * 0.35 - middle))[0];
      const label = text.filter(i => beside && Math.abs(i.y - beside.y) < 2 && i.x < x1).map(i => i.str).join(" ");
      const secret = a.password || (a.fieldFlags & 8192) !== 0 && a.fieldType === "Tx" || SECRET.test(`${a.fieldName ?? ""} ${a.alternativeText ?? ""}`.replace(/[_.]/g, " ")) || SECRET.test(label);
      const str = on ? (value && value !== "Off" && value === clean(a.checkBox ? a.exportValue : a.buttonValue) ? "[x]" : "[ ]") : !value ? "[empty]" : secret ? "[value hidden]" : `[value: ${value}]`;
      const size = beside?.fontSize ?? Math.min(12, y2 - y1);
      fields.push({ str, x: x1, y: beside?.y ?? middle - size * 0.35, width: x2 - x1, height: size, fontSize: size });
    } else if (a.subtype === "Link" && /^(?:https?|mailto):/i.test(a.url ?? "") && links.size < MAX_LINKS) {
      const label = clean(text.filter(i => i.x + i.width > x1 + 1 && i.x < x2 - 1 && i.y > y1 - 2 && i.y < y2).map(i => i.str).join(" ")).slice(0, 80);
      if (!label.includes(a.url.replace(/^\w+:(?:\/\/)?|\/$/g, "")) && !links.has(a.url)) links.set(a.url, label);
    } else if (a.subtype !== "Popup" && a.subtype !== "Widget" && a.subtype !== "Link") {
      const comment = clean(a.contentsObj?.str), on = clean(a.overlaidText);
      if (comment) lines.push(`[${a.subtype === "FreeText" ? "Typed on the page" : on ? `Comment on "${on.slice(0, 80)}"` : "Comment"}: ${comment}]`);
    }
  }
  for (const [url, label] of links) lines.push(`[Link${label ? ` "${label}"` : ""}: ${url.slice(0, 300)}]`);
  return { fields, lines };
}
