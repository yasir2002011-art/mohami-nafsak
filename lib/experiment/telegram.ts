import { safeEqual } from "@/lib/experiment/core";

/**
 * تيليجرام (Bot API) — مجاني بالكامل، بلا موافقات.
 *
 * المتغيرات: TELEGRAM_BOT_TOKEN (من BotFather)، TELEGRAM_WEBHOOK_SECRET (قيمة تخترعها
 * أنت، 16 حرفًا فأكثر؛ يرسلها تيليجرام مع كل حدث في الترويسة X-Telegram-Bot-Api-Secret-Token).
 *
 * البوتات في تيليجرام لا تستقبل مكالمات؛ القناة للكتابة والرسائل الصوتية فقط.
 */

const API = "https://api.telegram.org";

export function telegramConfigured(): boolean {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN && (process.env.TELEGRAM_WEBHOOK_SECRET ?? "").length >= 16);
}

export function telegramSecretValid(header: string | null): boolean {
  const expected = process.env.TELEGRAM_WEBHOOK_SECRET ?? "";
  return expected.length >= 16 && safeEqual(header ?? "", expected);
}

async function call(method: string, payload: Record<string, unknown>): Promise<unknown> {
  const response = await fetch(`${API}/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`telegram ${method} ${response.status}`);
  return response.json();
}

/** يرسل نصًا (حد تيليجرام 4096 حرفًا). لا يرمي خطأ. */
export async function sendTelegramText(chatId: number | string, text: string): Promise<boolean> {
  try {
    await call("sendMessage", { chat_id: chatId, text: text.slice(0, 4000), disable_web_page_preview: true });
    return true;
  } catch {
    return false;
  }
}

/** «يكتب…» أثناء تجهيز الجواب، حتى يشعر المستخدم أن أحدًا يرد */
export async function sendTyping(chatId: number | string): Promise<void> {
  await call("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
}

/** تنزيل رسالة صوتية: file_id ← مسار مؤقت ← الملف */
export async function downloadTelegramFile(fileId: string, maxBytes: number): Promise<{ data: Buffer; mime: string } | null> {
  const info = (await call("getFile", { file_id: fileId }).catch(() => null)) as {
    ok?: boolean;
    result?: { file_path?: string; file_size?: number };
  } | null;
  const path = info?.result?.file_path;
  if (!info?.ok || !path || Number(info.result?.file_size ?? 0) > maxBytes) return null;
  const file = await fetch(`${API}/file/bot${process.env.TELEGRAM_BOT_TOKEN}/${path}`, { cache: "no-store" }).catch(
    () => null,
  );
  if (!file?.ok) return null;
  const data = Buffer.from(await file.arrayBuffer());
  if (data.length > maxBytes) return null;
  // الرسائل الصوتية في تيليجرام OGG/Opus
  return { data, mime: path.endsWith(".mp3") ? "audio/mpeg" : path.endsWith(".m4a") ? "audio/mp4" : "audio/ogg" };
}

export interface TelegramInbound {
  updateId: number;
  chatId: number;
  userId: string;
  chatType: string;
  text?: string;
  voiceId?: string;
  command?: string;
  other: boolean;
}

/** يستخرج الرسالة من الحدث؛ يتجاهل ما ليس رسالة خاصة من مستخدم */
export function parseTelegram(payload: unknown): TelegramInbound | null {
  const update = payload as {
    update_id?: number;
    message?: {
      chat?: { id?: number; type?: string };
      from?: { id?: number; is_bot?: boolean };
      text?: string;
      voice?: { file_id?: string };
      audio?: { file_id?: string };
    };
  };
  const m = update?.message;
  if (typeof update?.update_id !== "number" || !m?.chat?.id || !m.from?.id || m.from.is_bot) return null;
  const text = typeof m.text === "string" ? m.text : undefined;
  const command = text?.startsWith("/") ? text.split(/\s+/)[0].slice(1).split("@")[0].toLowerCase() : undefined;
  const voiceId = m.voice?.file_id ?? m.audio?.file_id;
  return {
    updateId: update.update_id,
    chatId: m.chat.id,
    userId: String(m.from.id),
    chatType: m.chat.type ?? "",
    text: command ? undefined : text,
    voiceId,
    command,
    other: !text && !voiceId,
  };
}
