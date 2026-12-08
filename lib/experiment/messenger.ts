import crypto from "node:crypto";
import { safeEqual } from "@/lib/experiment/core";

/**
 * فيسبوك ماسنجر (Messenger Platform) — رسائل نصية وصوتية، ومكالمات صوتية يبدؤها المستخدم.
 *
 * المتغيرات: MESSENGER_PAGE_ID، MESSENGER_PAGE_TOKEN (رمز الصفحة)، MESSENGER_APP_SECRET
 * (لتوقيع الويب هوك)، MESSENGER_VERIFY_TOKEN (للتحقق الأولي، 16 حرفًا فأكثر).
 *
 * المكالمات: لا يوجد لها موصّل جاهز في LiveKit (بخلاف واتساب)، فتمر عبر جسر في
 * voice-agent/messenger_bridge.py. هذا الملف يوصل حدث المكالمة إلى الجسر فقط.
 *
 * ملاحظة صريحة: شكل حمولة أحداث المكالمات في ماسنجر مكتوب من ملخص الوثائق لا من حدث
 * حقيقي، فالمحلّل أدناه متسامح ويبحث عن الحقول في أكثر من موضع.
 */

const GRAPH = `https://graph.facebook.com/${process.env.MESSENGER_GRAPH_VERSION || "v27.0"}`;

export function messengerConfigured(): boolean {
  return Boolean(process.env.MESSENGER_PAGE_ID && process.env.MESSENGER_PAGE_TOKEN && process.env.MESSENGER_APP_SECRET);
}

/** توقيع Meta: X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(الجسم الخام، سر التطبيق) */
export function messengerSignatureValid(rawBody: string, header: string | null): boolean {
  const appSecret = process.env.MESSENGER_APP_SECRET;
  if (!appSecret || !header?.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex");
  return safeEqual(header.slice(7), expected);
}

/** رد ضمن نافذة 24 ساعة بعد رسالة المستخدم (حد ماسنجر 2000 حرف للرسالة) */
export async function sendMessengerText(psid: string, text: string): Promise<boolean> {
  const parts = splitText(text, 1900);
  try {
    for (const part of parts) {
      const response = await fetch(`${GRAPH}/${process.env.MESSENGER_PAGE_ID}/messages`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.MESSENGER_PAGE_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ recipient: { id: psid }, messaging_type: "RESPONSE", message: { text: part } }),
        cache: "no-store",
      });
      if (!response.ok) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** «يكتب…» أثناء تجهيز الجواب */
export async function sendMessengerTyping(psid: string): Promise<void> {
  await fetch(`${GRAPH}/${process.env.MESSENGER_PAGE_ID}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.MESSENGER_PAGE_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ recipient: { id: psid }, sender_action: "typing_on" }),
    cache: "no-store",
  }).catch(() => {});
}

function splitText(text: string, max: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const cut = Math.max(rest.lastIndexOf("\n", max), rest.lastIndexOf(" ", max), Math.floor(max / 2));
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out.slice(0, 3);
}

/** تنزيل مرفق صوتي من رابط Meta المؤقت (لا يحتاج رمزًا؛ ولا نرسل رمزًا لغير نطاقاتها) */
export async function downloadMessengerAudio(url: string, maxBytes: number): Promise<{ data: Buffer; mime: string } | null> {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  if (!/(^|\.)(fbsbx\.com|facebook\.com|fbcdn\.net|messenger\.com)$/.test(host)) return null;
  const file = await fetch(url, { cache: "no-store" }).catch(() => null);
  if (!file?.ok) return null;
  const length = Number(file.headers.get("content-length") ?? 0);
  if (length > maxBytes) return null;
  const data = Buffer.from(await file.arrayBuffer());
  if (data.length > maxBytes) return null;
  const mime = (file.headers.get("content-type") ?? "audio/mp4").split(";")[0].trim();
  return { data, mime: mime.startsWith("audio/") || mime.startsWith("video/") ? mime.replace("video/", "audio/") : "audio/mp4" };
}

export interface MessengerInbound {
  psid: string;
  mid: string;
  text?: string;
  audioUrl?: string;
  other: boolean;
}

/** الرسائل الواردة (entry[].messaging[]). يتجاهل الصدى ورسائل الصفحة نفسها وإشعارات القراءة */
export function parseMessengerMessages(payload: unknown): MessengerInbound[] {
  const out: MessengerInbound[] = [];
  const body = payload as { object?: string; entry?: unknown[] };
  if (body?.object !== "page" || !Array.isArray(body.entry)) return out;
  for (const entry of body.entry) {
    for (const raw of (entry as { messaging?: unknown[] })?.messaging ?? []) {
      const event = raw as {
        sender?: { id?: string };
        message?: {
          mid?: string;
          is_echo?: boolean;
          text?: string;
          attachments?: { type?: string; payload?: { url?: string } }[];
        };
      };
      const m = event.message;
      const psid = event.sender?.id;
      if (!m?.mid || !psid || m.is_echo || psid === process.env.MESSENGER_PAGE_ID) continue;
      const audio = m.attachments?.find((a) => a?.type === "audio" && a.payload?.url);
      out.push({
        psid,
        mid: m.mid,
        text: typeof m.text === "string" ? m.text : undefined,
        audioUrl: audio?.payload?.url,
        other: !m.text && !audio,
      });
    }
  }
  return out;
}

export interface MessengerCall {
  id: string;
  psid: string;
  event: string;
  direction: string;
}

/**
 * أحداث المكالمات (حقل calls): connect عند اتصال المستخدم، terminate عند الإنهاء.
 * نبحث في الحمولة كلها عن كائن فيه event ومعرّف مكالمة، لأن موضع الحقول غير مؤكد.
 */
export function parseMessengerCalls(payload: unknown): MessengerCall[] {
  const out: MessengerCall[] = [];
  const seen = new Set<string>();
  const visit = (node: unknown, depth: number) => {
    if (!node || typeof node !== "object" || depth > 8) return;
    if (Array.isArray(node)) {
      node.forEach((child) => visit(child, depth + 1));
      return;
    }
    const record = node as Record<string, unknown>;
    const event = typeof record.event === "string" ? record.event.toLowerCase() : "";
    const id = typeof record.id === "string" ? record.id : typeof record.call_id === "string" ? record.call_id : "";
    if ((event === "connect" || event === "terminate") && id && !seen.has(`${id}|${event}`)) {
      seen.add(`${id}|${event}`);
      const from = record.from as { id?: string } | string | undefined;
      out.push({
        id,
        event,
        psid: typeof from === "string" ? from : (from?.id ?? ""),
        direction: String(record.call_direction ?? record.direction ?? "").toLowerCase(),
      });
      return;
    }
    for (const child of Object.values(record)) visit(child, depth + 1);
  };
  visit(payload, 0);
  return out;
}

/** يسلّم المكالمة إلى الجسر (voice-agent/messenger_bridge.py) ليقبلها ويُدخلها غرفة الوكيل */
export async function forwardCallToBridge(action: "connect" | "terminate", call: MessengerCall): Promise<boolean> {
  const base = (process.env.MESSENGER_BRIDGE_URL ?? "").replace(/\/$/, "");
  const secret = process.env.EXPERIMENT_AGENT_SECRET ?? "";
  if (!base || secret.length < 24) return false;
  try {
    const response = await fetch(`${base}/messenger/${action}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
      body: JSON.stringify({ call_id: call.id }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}
