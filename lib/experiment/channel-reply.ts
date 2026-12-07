import { channelRules, phoneHash, techLog, type Channel } from "@/lib/experiment/core";
import { answerFamilyQuestion } from "@/lib/family-answer";
import { transcribe } from "@/lib/gemini-voice";
import { checkRateLimit } from "@/lib/rate-limit";

/**
 * الرد المشترك لقنوات المراسلة (واتساب، تيليجرام، ماسنجر).
 *
 * كل قناة تتولى ما يخصها (التحقق من التوقيع، شكل الحمولة، الإرسال)، ثم تستدعي هذا
 * الملف ليطبّق القواعد نفسها في كل مكان: منع التكرار، حدود الطلبات، تحويل الرسالة
 * الصوتية إلى نص، مسار الإجابة الوحيد (lib/family-answer.ts)، وصياغة الرد المكتوب.
 *
 * بلا ذاكرة: كل رسالة تُجاب وحدها. لا يُحفظ نص ولا صوت، ولا يُكتب في السجل غير
 * القناة والنتيجة والمدة.
 */

type MessagingChannel = Extract<Channel, "whatsapp" | "telegram" | "messenger">;

export interface IncomingChannelMessage {
  channel: MessagingChannel;
  /** معرّف المستخدم في القناة (رقم أو معرّف): يُستعمل بصمةً فقط */
  userId: string;
  /** معرّف الرسالة لمنع معالجة الحدث نفسه مرتين */
  messageId: string;
  text?: string;
  /** يجلب الرسالة الصوتية عند الحاجة فقط */
  audio?: () => Promise<{ data: Buffer; mime: string } | null>;
  /** نوع غير مدعوم (صورة، ملصق…) */
  unsupported?: boolean;
}

const UNCLEAR_AUDIO = "معليش، ما قدرت أسمع الرسالة الصوتية بوضوح. ممكن تعيدها أو تكتب سؤالك؟";
const UNSUPPORTED = "أقدر أستقبل رسائل نصية وصوتية فقط. اكتب سؤالك أو سجّله صوتيًا.";
const FAILED = "معليش، صار عندي خلل بسيط. ممكن تعيد سؤالك بعد شوي؟";
const PAUSED = "المحامي الاصطناعي متوقف مؤقتًا. تقدر تستخدم كواشف موقع محامي نفسك: mohaminafsak.com";
const NOTICE =
  "تنبيه: يرد عليك مساعد آلي. كلامك يُعالَج لدى مزوّدين خارج المملكة (قوقل ومنصة المراسلة)، وقد تستخدم قوقل ما يصلها لتحسين خدماتها. لا نحفظ رسائلك. لا تذكر اسمك ولا رقم هويتك ولا ما يعرّف بك أو بغيرك. استمرارك يعني موافقتك.";
const SIGNATURE = "— المحامي الاصطناعي (مساعد آلي) من منصة محامي نفسك. الإجابة استرشادية ولا تغني عن محامٍ مرخّص. لا ترسل اسمك أو رقم هويتك.";

/**
 * يعيد نص الرد، أو null إن كان الصواب ألا يُرد (تكرار، تجاوز الحد، رسالة فارغة).
 */
export async function replyForChannel(message: IncomingChannelMessage): Promise<string | null> {
  const started = Date.now();
  const { channel } = message;

  // القنوات تعيد إرسال الحدث نفسه أحيانًا: نعالج كل رسالة مرة واحدة
  const seen = await checkRateLimit(`exp:${channel}:msg:${message.messageId.slice(-64)}`, 1, 86_400);
  if (!seen.allowed) return null;

  const who = phoneHash(`${channel}|${message.userId}`);
  const perMinute = await checkRateLimit(`exp:${channel}:min:${who}`, 6, 60);
  const perDay = await checkRateLimit(`exp:${channel}:day:${who}`, 60, 86_400);
  if (!perMinute.allowed || !perDay.allowed) {
    techLog(channel, "rate-limited");
    return null;
  }

  if (message.unsupported) return UNSUPPORTED;

  let question = (message.text ?? "").trim();
  if (!question && message.audio) {
    const media = await message.audio().catch(() => null);
    if (media) question = await transcribe(media.data, media.mime).catch(() => "");
    if (!question) {
      techLog(channel, "audio-unclear", Date.now() - started);
      return UNCLEAR_AUDIO;
    }
  }
  if (question.length < 2) return null;

  const result = await answerFamilyQuestion([{ role: "user", text: question }], "m", {
    extraRules: channelRules(channel),
  });
  const body = result.body as {
    ok?: boolean;
    answer?: string;
    safety?: { text: string };
    sources?: { cite: string }[];
  };
  if (!body.ok || !body.answer) {
    techLog(channel, `answer-failed-${result.status}`, Date.now() - started);
    return result.status === 503 && /موقوفة/.test(String((result.body as { error?: string }).error)) ? PAUSED : FAILED;
  }

  const cites = [...new Set((body.sources ?? []).map((source) => source.cite))].slice(0, 6);
  // إشعار المعالجة مع أول رد في اليوم لكل مستخدم (في الموقع تسبقه موافقة صريحة)
  const firstToday = await checkRateLimit(`exp:${channel}:notice:${who}`, 1, 86_400);
  techLog(channel, "answered", Date.now() - started);
  return [
    firstToday.allowed ? NOTICE : "",
    body.safety?.text,
    body.answer,
    cites.length ? `المصدر: ${cites.join("، ")}.` : "",
    SIGNATURE,
  ]
    .filter(Boolean)
    .join("\n\n");
}
