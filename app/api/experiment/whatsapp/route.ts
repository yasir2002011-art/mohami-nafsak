import crypto from "node:crypto";
import { after, NextResponse } from "next/server";
import { replyForChannel } from "@/lib/experiment/channel-reply";
import { experimentEnabled, numberAllowed, phoneHash, safeEqual, techLog } from "@/lib/experiment/core";
import { acceptWhatsAppCall, disconnectWhatsAppCall, livekitConfigured } from "@/lib/experiment/livekit";
import {
  downloadMedia,
  parseCalls,
  parseInbound,
  sendText,
  signatureValid,
  whatsappConfigured,
  type InboundCall,
  type InboundMessage,
} from "@/lib/experiment/whatsapp";
import { checkRateLimit } from "@/lib/rate-limit";

/**
 * ويب هوك واتساب (تجريبي):
 * - رسالة نصية أو صوتية ← مسار الإجابة القائم ← رد نصي.
 * - مكالمة واتساب يبدؤها المستخدم (مجانية) ← تُسلَّم إلى LiveKit ليرد الوكيل الصوتي.
 *
 * - مرحلة «المالك فقط»: لا يُرَد إلا على أرقام EXPERIMENT_ALLOWED_NUMBERS.
 * - بلا ذاكرة: كل رسالة تُجاب وحدها، لأننا لا نحفظ نصوص المحادثات في هذه المرحلة.
 * - لا يُكتب رقم ولا نص في السجلات.
 */

export const maxDuration = 60;

const MAX_AUDIO_BYTES = 4_000_000;

/** التحقق الأولي من Meta عند ربط الويب هوك */
export async function GET(request: Request) {
  if (!experimentEnabled()) return new Response("not found", { status: 404 });
  const params = new URL(request.url).searchParams;
  const expected = process.env.WHATSAPP_VERIFY_TOKEN ?? "";
  if (
    params.get("hub.mode") === "subscribe" &&
    expected.length >= 16 &&
    safeEqual(params.get("hub.verify_token") ?? "", expected)
  ) {
    return new Response(params.get("hub.challenge") ?? "", { status: 200 });
  }
  return new Response("forbidden", { status: 403 });
}

export async function POST(request: Request) {
  if (!experimentEnabled() || !whatsappConfigured()) return new Response("not found", { status: 404 });

  const raw = await request.text();
  if (!signatureValid(raw, request.headers.get("x-hub-signature-256"))) {
    return new Response("forbidden", { status: 403 });
  }

  let messages: InboundMessage[] = [];
  let calls: InboundCall[] = [];
  try {
    const payload = JSON.parse(raw);
    messages = parseInbound(payload);
    calls = parseCalls(payload);
  } catch {
    return NextResponse.json({ ok: true });
  }

  // نرد 200 فورًا (Meta تعيد الإرسال إن تأخرنا) ثم نعالج
  after(async () => {
    // المكالمات أولًا: يجب قبولها خلال ثوانٍ
    for (const call of calls) await handleCall(call).catch(() => techLog("whatsapp-call", "error"));
    for (const message of messages) await handle(message).catch(() => techLog("whatsapp", "error"));
  });
  return NextResponse.json({ ok: true });
}

async function handle(message: InboundMessage): Promise<void> {
  const e164 = `+${message.from.replace(/\D/g, "")}`;
  if (!numberAllowed(e164)) {
    techLog("whatsapp", "ignored-not-allowed");
    return;
  }

  const audioId = message.type === "audio" ? message.audioId : undefined;
  const reply = await replyForChannel({
    channel: "whatsapp",
    userId: e164,
    messageId: message.id,
    text: message.type === "text" ? message.text : undefined,
    audio: audioId ? () => downloadMedia(audioId, MAX_AUDIO_BYTES) : undefined,
    unsupported: message.type !== "text" && !audioId,
  });
  if (!reply) return;
  const sent = await sendText(message.from, reply);
  if (!sent) techLog("whatsapp", "send-failed");
}

/** مكالمة واتساب: نقبل فقط ما بدأه مستخدم من القائمة المسموحة، ولا نتصل نحن بأحد */
async function handleCall(call: InboundCall): Promise<void> {
  if (!livekitConfigured()) return;

  if (call.event === "terminate") {
    await disconnectWhatsAppCall(call.id).catch(() => {});
    techLog("whatsapp-call", "ended");
    return;
  }
  if (call.event !== "connect" || call.direction !== "USER_INITIATED" || !call.sdp) return;

  const e164 = `+${call.from.replace(/\D/g, "")}`;
  if (!numberAllowed(e164)) {
    techLog("whatsapp-call", "ignored-not-allowed");
    return;
  }
  const seen = await checkRateLimit(`exp:wa:call:${call.id.slice(-48)}`, 1, 3600);
  const perDay = await checkRateLimit(`exp:wa:calls:${phoneHash(e164)}`, 10, 86_400);
  if (!seen.allowed || !perDay.allowed) return;

  await acceptWhatsAppCall(call.id, call.sdp, `wa-${crypto.randomBytes(6).toString("hex")}`);
  techLog("whatsapp-call", "accepted");
}
