import { NextResponse } from "next/server";
import { aiLawyerPublic, channelRules, gateOpen, techLog } from "@/lib/experiment/core";
import { answerFamilyQuestion } from "@/lib/family-answer";
import { checkRateLimit, clientKey } from "@/lib/rate-limit";

/**
 * المحادثة المكتوبة للمحامي الاصطناعي في أول الموقع.
 *
 * مسار الإجابة القائم نفسه (lib/family-answer.ts) بقواعد القناة المكتوبة. لا يحفظ
 * شيئًا: سياق المحادثة يرسله المتصفح مع كل سؤال (آخر 6 أدوار) ويزول بإغلاق الصفحة.
 * الجواب يعود مع نسخة نطق موقّعة، فيسمعه الزائر بالصوت البشري إن شاء.
 */

export const maxDuration = 30;

const GLOBAL_DAILY = 3000;

export async function POST(request: Request) {
  if (!aiLawyerPublic() && !(await gateOpen())) {
    return NextResponse.json({ ok: false, error: "الخدمة غير متاحة الآن." }, { status: 404 });
  }

  const key = clientKey(request);
  const perMinute = await checkRateLimit(`ai:chat:min:${key}`, 8, 60);
  const perDay = await checkRateLimit(`ai:chat:day:${key}`, 80, 86_400);
  const day = new Date().toISOString().slice(0, 10);
  const global = await checkRateLimit(`ai:chat:global:${day}`, GLOBAL_DAILY, 86_400);
  if (!perMinute.allowed || !perDay.allowed || !global.allowed) {
    return NextResponse.json(
      {
        ok: false,
        retryable: !perMinute.allowed,
        error: !global.allowed ? "الخدمة مزدحمة اليوم. حاول لاحقًا." : "تجاوزت الحد المسموح من الأسئلة. حاول لاحقًا.",
      },
      { status: 429 },
    );
  }

  let body: { messages?: unknown; gender?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "طلب غير صالح." }, { status: 400 });
  }

  const started = Date.now();
  const result = await answerFamilyQuestion(body?.messages, body?.gender === "f" ? "f" : "m", {
    extraRules: channelRules("web", true),
  });
  techLog("web-chat", result.status === 200 ? "answered" : `fail-${result.status}`, Date.now() - started);
  return NextResponse.json(result.body, { status: result.status });
}
