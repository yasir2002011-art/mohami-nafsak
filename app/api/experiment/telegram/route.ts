import { after, NextResponse } from "next/server";
import { replyForChannel } from "@/lib/experiment/channel-reply";
import { experimentEnabled, idAllowed, techLog } from "@/lib/experiment/core";
import {
  downloadTelegramFile,
  parseTelegram,
  sendTelegramText,
  sendTyping,
  telegramConfigured,
  telegramSecretValid,
} from "@/lib/experiment/telegram";

/**
 * ويب هوك بوت تيليجرام: رسالة نصية أو صوتية ← مسار الإجابة القائم ← رد مكتوب.
 * المحادثات الخاصة فقط (لا مجموعات). لا يُحفظ شيء، ولا يُكتب معرّف ولا نص في السجل.
 */

export const maxDuration = 60;

const MAX_AUDIO_BYTES = 4_000_000;

const WELCOME =
  "هلا والله، معك المحامي الاصطناعي من منصة محامي نفسك (مساعد آلي، لست إنسانًا ولا محاميًا).\n\n" +
  "اكتب سؤالك أو سجّله صوتيًا في مسائل الأسرة: الحضانة، النفقة، الطلاق والخلع، الزيارة، المواريث. أجيبك من نصوص الأنظمة الرسمية وأذكر المادة، والإجابة استرشادية والقرار للمحكمة.\n\n" +
  "قبل أن تبدأ: كلامك يُعالَج لدى قوقل وتيليجرام خارج المملكة، وقد تستخدم قوقل ما يصلها لتحسين خدماتها. فلا تذكر اسمك ولا رقم هويتك ولا جوالك ولا ما يعرّف بك أو بغيرك. لا نحفظ رسائلك. إرسالك سؤالًا يعني موافقتك على ذلك.";

export async function POST(request: Request) {
  if (!experimentEnabled() || !telegramConfigured()) return new Response("not found", { status: 404 });
  if (!telegramSecretValid(request.headers.get("x-telegram-bot-api-secret-token"))) {
    return new Response("forbidden", { status: 403 });
  }

  const inbound = parseTelegram(await request.json().catch(() => null));
  // نرد 200 فورًا (تيليجرام يعيد الإرسال إن تأخرنا) ثم نعالج
  if (inbound && inbound.chatType === "private") {
    after(async () => {
      if (!idAllowed("telegram", inbound.userId)) {
        techLog("telegram", "ignored-not-allowed");
        return;
      }
      if (inbound.command === "start" || inbound.command === "help") {
        await sendTelegramText(inbound.chatId, WELCOME);
        return;
      }
      if (inbound.command) return;
      await sendTyping(inbound.chatId);
      const voiceId = inbound.voiceId;
      const reply = await replyForChannel({
        channel: "telegram",
        userId: inbound.userId,
        messageId: String(inbound.updateId),
        text: inbound.text,
        audio: voiceId ? () => downloadTelegramFile(voiceId, MAX_AUDIO_BYTES) : undefined,
        unsupported: inbound.other,
      }).catch(() => null);
      if (reply && !(await sendTelegramText(inbound.chatId, reply))) techLog("telegram", "send-failed");
    });
  }
  return NextResponse.json({ ok: true });
}
