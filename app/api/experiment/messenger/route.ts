import { after, NextResponse } from "next/server";
import { replyForChannel } from "@/lib/experiment/channel-reply";
import { experimentEnabled, idAllowed, phoneHash, safeEqual, techLog } from "@/lib/experiment/core";
import {
  downloadMessengerAudio,
  forwardCallToBridge,
  messengerConfigured,
  messengerSignatureValid,
  parseMessengerCalls,
  parseMessengerMessages,
  sendMessengerText,
  sendMessengerTyping,
  type MessengerCall,
  type MessengerInbound,
} from "@/lib/experiment/messenger";
import { checkRateLimit } from "@/lib/rate-limit";

/**
 * ويب هوك صفحة فيسبوك (ماسنجر):
 * - رسالة نصية أو صوتية ← مسار الإجابة القائم ← رد مكتوب.
 * - مكالمة صوتية يبدؤها المستخدم ← الجسر (voice-agent/messenger_bridge.py) ← الوكيل الصوتي.
 * المنصة لا تتصل بأحد. لا يُحفظ شيء، ولا يُكتب معرّف ولا نص في السجل.
 */

export const maxDuration = 60;

const MAX_AUDIO_BYTES = 4_000_000;

/** التحقق الأولي من Meta عند ربط الويب هوك */
export async function GET(request: Request) {
  if (!experimentEnabled()) return new Response("not found", { status: 404 });
  const params = new URL(request.url).searchParams;
  const expected = process.env.MESSENGER_VERIFY_TOKEN ?? "";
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
  if (!experimentEnabled() || !messengerConfigured()) return new Response("not found", { status: 404 });

  const raw = await request.text();
  if (!messengerSignatureValid(raw, request.headers.get("x-hub-signature-256"))) {
    return new Response("forbidden", { status: 403 });
  }

  let messages: MessengerInbound[] = [];
  let calls: MessengerCall[] = [];
  try {
    const payload = JSON.parse(raw);
    messages = parseMessengerMessages(payload);
    calls = parseMessengerCalls(payload);
  } catch {
    return NextResponse.json({ ok: true });
  }

  // نرد 200 فورًا ثم نعالج؛ المكالمات أولًا لأن قبولها مقيّد بستين ثانية
  after(async () => {
    for (const call of calls) await handleCall(call).catch(() => techLog("messenger-call", "error"));
    for (const message of messages) await handle(message).catch(() => techLog("messenger", "error"));
  });
  return NextResponse.json({ ok: true });
}

async function handle(message: MessengerInbound): Promise<void> {
  if (!idAllowed("messenger", message.psid)) {
    techLog("messenger", "ignored-not-allowed");
    return;
  }
  await sendMessengerTyping(message.psid);
  const audioUrl = message.audioUrl;
  const reply = await replyForChannel({
    channel: "messenger",
    userId: message.psid,
    messageId: message.mid,
    text: message.text,
    audio: audioUrl ? () => downloadMessengerAudio(audioUrl, MAX_AUDIO_BYTES) : undefined,
    unsupported: message.other,
  });
  if (reply && !(await sendMessengerText(message.psid, reply))) techLog("messenger", "send-failed");
}

/** مكالمة ماسنجر: نقبل فقط ما بدأه المستخدم، ولا نتصل نحن بأحد */
async function handleCall(call: MessengerCall): Promise<void> {
  if (call.event === "terminate") {
    await forwardCallToBridge("terminate", call);
    techLog("messenger-call", "ended");
    return;
  }
  if (call.direction && !call.direction.includes("user")) return;
  if (!call.psid || !idAllowed("messenger", call.psid)) {
    techLog("messenger-call", "ignored-not-allowed");
    return;
  }
  const seen = await checkRateLimit(`exp:ms:call:${call.id.slice(-64)}`, 1, 3600);
  const perDay = await checkRateLimit(`exp:ms:calls:${phoneHash(`messenger|${call.psid}`)}`, 10, 86_400);
  const day = new Date().toISOString().slice(0, 10);
  const global = await checkRateLimit(`exp:video:global:${day}`, Number(process.env.AI_LAWYER_DAILY_CALLS) || 30, 86_400);
  if (!seen.allowed || !perDay.allowed || !global.allowed) return;

  const ok = await forwardCallToBridge("connect", call);
  techLog("messenger-call", ok ? "forwarded" : "bridge-failed");
}
