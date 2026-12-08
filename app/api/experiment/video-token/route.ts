import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { aiLawyerPublic, experimentEnabled, gateOpen, techLog } from "@/lib/experiment/core";
import { dispatchAgent, livekitConfigured, webToken } from "@/lib/experiment/livekit";
import { checkRateLimit, clientKey } from "@/lib/rate-limit";

/**
 * مكالمة الصوت أو الفيديو داخل الموقع: غرفة جديدة + استدعاء الوكيل + رمز دخول الزائر.
 * للعموم إن فُتح المحامي الاصطناعي (aiLawyerPublic)، وإلا للمالك خلف البوّابة.
 *
 * سقف يومي عام للمكالمات (AI_LAWYER_DAILY_CALLS، افتراضيًا 30) لأن باقة LiveKit
 * المجانية 1000 دقيقة وكيل شهريًا، والمكالمة حتى 15 دقيقة.
 */
export async function POST(request: Request) {
  if (!experimentEnabled() || !(aiLawyerPublic() || (await gateOpen()))) {
    return NextResponse.json({ ok: false }, { status: 404 });
  }
  if (!livekitConfigured()) {
    return NextResponse.json({ ok: false, error: "المكالمات غير مهيّأة بعد. جرّب المحادثة المكتوبة." }, { status: 503 });
  }

  const body = (await request.json().catch(() => ({}))) as { gender?: unknown; mode?: unknown };
  const gender = body.gender === "f" ? "f" : "m";
  const mode = body.mode === "video" ? "video" : "voice";

  const limit = await checkRateLimit(`exp:video:${clientKey(request)}`, 10, 86_400);
  if (!limit.allowed) return NextResponse.json({ ok: false, error: "وصلت الحد اليومي للمكالمات." }, { status: 429 });
  const day = new Date().toISOString().slice(0, 10);
  const cap = Number(process.env.AI_LAWYER_DAILY_CALLS) || 30;
  const global = await checkRateLimit(`exp:video:global:${day}`, cap, 86_400);
  if (!global.allowed) {
    return NextResponse.json(
      { ok: false, error: "المكالمات مزدحمة اليوم. جرّب المحادثة المكتوبة أو عد غدًا." },
      { status: 429 },
    );
  }

  try {
    const room = `web-${crypto.randomBytes(6).toString("hex")}`;
    await dispatchAgent(room, { mode: "web", gender, view: mode });
    techLog(mode, "room-created");
    return NextResponse.json({ ok: true, url: process.env.LIVEKIT_URL, room, token: webToken(room, "visitor") });
  } catch {
    techLog(mode, "dispatch-failed");
    return NextResponse.json({ ok: false, error: "تعذّر بدء المكالمة الآن." }, { status: 502 });
  }
}
