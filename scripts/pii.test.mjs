// اختبار طبقة التنقية (lib/pii.ts) — بلا خادم:  node --experimental-strip-types scripts/pii.test.mjs
import assert from "node:assert/strict";
import { scrubPersonalData } from "../lib/pii.ts";

const cases = [
  // [النص، ما يجب ألا يبقى، ما يجب أن يبقى]
  ["رقم هويتي 1012345678 وأبغى أعرف حقي", "1012345678", "حقي"],
  ["إقامتي ٢٣٤٥٦٧٨٩٠١", "2345678901", "إقامتي"],
  ["جوالي 0551234567", "0551234567", "جوالي"],
  ["كلمني على +966 55 123 4567", "123 4567", "كلمني"],
  ["الآيبان SA0380000000608010167519", "SA0380000000608010167519", "الآيبان"],
  ["إيميلي test.user@example.com", "test.user@example.com", "إيميلي"],
  ["رقم الصك 4401234567123", "4401234567123", "الصك"],
  ["القضية رقم 447123456", "447123456", "القضية"],
];
for (const [input, gone, kept] of cases) {
  const { text, redacted } = scrubPersonalData(input);
  assert.ok(!text.includes(gone), `بقي «${gone}» في: ${text}`);
  assert.ok(text.includes(kept), `حُذف «${kept}» خطأً: ${text}`);
  assert.ok(redacted > 0, `لم يُحجب شيء: ${input}`);
}

// ما يجب ألا يُمس: أرقام المواد والأعمار والمبالغ والتواريخ
const untouched = [
  "وش تقول المادة 124 من نظام الأحوال الشخصية؟",
  "عمر ولدي 7 سنوات وبنتي 15",
  "النفقة 3000 ريال شهريًا",
  "تطلقت في 1445/03/12",
  "المادتين 12 و13",
];
for (const input of untouched) {
  const { text, redacted } = scrubPersonalData(input);
  assert.equal(redacted, 0, `حُجب خطأً: ${input} ← ${text}`);
  assert.equal(text, input);
}

console.log(`pii: ${cases.length + untouched.length} حالة ناجحة`);
