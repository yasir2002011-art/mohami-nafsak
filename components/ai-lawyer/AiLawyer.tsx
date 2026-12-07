"use client";

import { useState } from "react";
import LiveCall from "@/components/ai-lawyer/LiveCall";
import TextChat from "@/components/ai-lawyer/TextChat";

/**
 * «المحامي الاصطناعي» في أول الموقع: فيديو، صوت، كتابة — في مسائل الأحوال الأسرية.
 *
 * قبل أي شيء: إشعار واضح وموافقة صريحة (المعالجة خارج المملكة، لا تذكر ما يعرّف بك)،
 * واختيار «رجل/امرأة» ليخاطبه المساعد بصيغته. لا شيء يُرسل قبل الموافقة.
 * المنطق القانوني كله على الخادم في lib/family-answer.ts؛ هذا المكوّن عرض فقط.
 */

export type Mode = "video" | "voice" | "text";
export type Gender = "m" | "f";

const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: "video", label: "فيديو", hint: "مكالمة مرئية مع ترجمة حية تحت الصورة" },
  { id: "voice", label: "صوت", hint: "مكالمة صوتية تتكلم فيها كأنك على الهاتف" },
  { id: "text", label: "كتابة", hint: "محادثة مكتوبة، وتسمع الجواب بصوت بشري إن شئت" },
];

export default function AiLawyer({ callsReady }: { callsReady: boolean }) {
  const [mode, setMode] = useState<Mode>(callsReady ? "video" : "text");
  const [gender, setGender] = useState<Gender | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [started, setStarted] = useState(false);

  const canStart = agreed && gender !== null && (mode === "text" || callsReady);

  return (
    <section
      id="ai-lawyer"
      aria-labelledby="ai-lawyer-title"
      className="card-soft scroll-mt-24 overflow-hidden text-start text-slate-900"
    >
      <div className="border-b border-brand-200 px-5 pb-4 pt-5">
        <div className="flex items-center gap-2">
          <span className="badge bg-gold-100 text-brand-900">مجاني · مساعد آلي</span>
          <span className="badge border border-brand-200 text-slate-600">الأحوال الأسرية</span>
        </div>
        <h2 id="ai-lawyer-title" className="mt-3 text-xl font-extrabold text-slate-900">
          كلّم المحامي الاصطناعي
        </h2>
        <p className="mt-1 text-sm leading-relaxed text-slate-600">
          اسأله عن الحضانة والنفقة والطلاق والخلع والزيارة والمواريث. يجيبك من نصوص الأنظمة الرسمية ويذكر لك
          المادة، والقرار الأخير للمحكمة.
        </p>

        {/* اختيار الطريقة: يُقفل أثناء المكالمة */}
        <div className="pill-tabs mt-4 !flex w-full" role="tablist" aria-label="طريقة التواصل">
          {MODES.map((item) => {
            const disabled = started || (item.id !== "text" && !callsReady);
            const active = mode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                disabled={disabled && !active}
                onClick={() => setMode(item.id)}
                className={`pill flex-1 text-center ${active ? "!bg-brand-900 !text-white" : ""} disabled:opacity-40`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
        <p className="mt-2 text-xs text-slate-500">
          {MODES.find((item) => item.id === mode)?.hint}
          {!callsReady && mode === "text" && " (المكالمات تُفعَّل قريبًا)"}
        </p>
      </div>

      <div className="p-5">
        {!started ? (
          <Consent
            gender={gender}
            setGender={setGender}
            agreed={agreed}
            setAgreed={setAgreed}
            canStart={canStart}
            mode={mode}
            onStart={() => setStarted(true)}
          />
        ) : mode === "text" ? (
          <TextChat gender={gender ?? "m"} onClose={() => setStarted(false)} />
        ) : (
          <LiveCall mode={mode} gender={gender ?? "m"} onClose={() => setStarted(false)} />
        )}
      </div>
    </section>
  );
}

function Consent({
  gender,
  setGender,
  agreed,
  setAgreed,
  canStart,
  mode,
  onStart,
}: {
  gender: Gender | null;
  setGender: (g: Gender) => void;
  agreed: boolean;
  setAgreed: (v: boolean) => void;
  canStart: boolean;
  mode: Mode;
  onStart: () => void;
}) {
  return (
    <div className="space-y-4">
      <div className="legal-box text-sm leading-relaxed text-slate-700">
        <p className="font-extrabold text-slate-900">قبل أن تبدأ</p>
        <ul className="mt-2 list-disc space-y-1 ps-5">
          <li>يرد عليك مساعد آلي، لا إنسان ولا محامٍ. إجاباته استرشادية ولا تغني عن محامٍ مرخّص.</li>
          <li>
            كلامك يُعالَج لدى مزوّدين <strong>خارج المملكة</strong>: قوقل لفهم الكلام والإجابة والصوت، وخدمة
            LiveKit لنقل المكالمة. وقد تستخدم قوقل ما يصلها لتحسين خدماتها.
          </li>
          <li>
            <strong>لا تذكر اسمك ولا رقم هويتك ولا جوالك</strong> ولا ما يعرّف بك أو بغيرك. نحجب الأرقام المعرِّفة من
            الكتابة تلقائيًا، لكن لا نستطيع حجبها من الصوت.
          </li>
          <li>لا نحفظ صوتك ولا نص محادثتك، وتنتهي المحادثة بإغلاق الصفحة.</li>
        </ul>
      </div>

      <fieldset>
        <legend className="label">كيف يخاطبك المساعد؟</legend>
        <div className="flex gap-2">
          {(
            [
              ["m", "رجل"],
              ["f", "امرأة"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={gender === value}
              onClick={() => setGender(value)}
              className={`btn-ghost flex-1 justify-center !py-2 ${gender === value ? "!border-gold-600 !bg-gold-100" : ""}`}
            >
              {label}
            </button>
          ))}
        </div>
      </fieldset>

      <label className="flex items-start gap-2.5 text-sm font-semibold leading-relaxed text-slate-800">
        <input
          type="checkbox"
          checked={agreed}
          onChange={(event) => setAgreed(event.target.checked)}
          className="mt-1.5 h-4 w-4 shrink-0 accent-[var(--ink)]"
        />
        قرأت ما سبق، وأوافق على معالجة كلامي على هذا النحو.
      </label>

      <button type="button" onClick={onStart} disabled={!canStart} className="btn-brand w-full justify-center disabled:opacity-40">
        {mode === "text" ? "ابدأ المحادثة" : mode === "video" ? "ابدأ مكالمة الفيديو" : "ابدأ المكالمة الصوتية"}
      </button>
      {mode !== "text" && (
        <p className="text-center text-xs text-slate-500">سيطلب المتصفح إذن الميكروفون{mode === "video" ? " والكاميرا" : ""}.</p>
      )}
    </div>
  );
}
