"use client";

import { useEffect, useRef, useState } from "react";
import { bestDeviceVoice, Player } from "@/lib/voice-call";
import type { Gender } from "@/components/ai-lawyer/AiLawyer";

/**
 * المحادثة المكتوبة. السياق في ذاكرة الصفحة فقط (آخر 6 أدوار تُرسل مع كل سؤال)،
 * ولا يُحفظ شيء. كل جواب يمكن سماعه بالصوت البشري المصمَّم؛ وإن تعذّر (حصة الصوت
 * المجانية محدودة) قُرئ بصوت الجهاز.
 */

interface Source {
  id: string;
  cite: string;
  section?: string;
  text: string;
  url?: string;
}

interface Message {
  id: number;
  role: "user" | "assistant";
  text: string;
  sources?: Source[];
  safety?: string;
  speech?: { text: string; sig: string; tone: string };
}

const SUGGESTIONS = [
  "متى تنتقل حضانة الولد من أمه؟",
  "كيف أطالب بنفقة عيالي؟",
  "وش الفرق بين الطلاق والخلع؟",
  "كيف أثبت الزيارة للأب؟",
];

export default function TextChat({ gender, onClose }: { gender: Gender; onClose: () => void }) {
  const [messages, setMessages] = useState<Message[]>([
    {
      id: 0,
      role: "assistant",
      text:
        gender === "f"
          ? "هلا والله، معكِ المحامي الاصطناعي من منصة محامي نفسك. اكتبي سؤالكِ في مسائل الأسرة، وأوضح لكِ وش يقول النظام."
          : "هلا والله، معك المحامي الاصطناعي من منصة محامي نفسك. اكتب سؤالك في مسائل الأسرة، وأوضح لك وش يقول النظام.",
    },
  ]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [speaking, setSpeaking] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<{ ctx: AudioContext; player: Player } | null>(null);
  const nextId = useRef(1);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, busy]);

  useEffect(
    () => () => {
      playerRef.current?.player.stop();
      void playerRef.current?.ctx.close().catch(() => {});
      if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
    },
    [],
  );

  const send = async (raw: string) => {
    const question = raw.trim();
    if (!question || busy) return;
    setError("");
    setDraft("");
    const mine: Message = { id: nextId.current++, role: "user", text: question };
    const history = [...messages.slice(1), mine].slice(-7).map((m) => ({ role: m.role, text: m.text }));
    setMessages((list) => [...list, mine]);
    setBusy(true);
    try {
      const response = await fetch("/api/ai-lawyer/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: history, gender }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        answer?: string;
        sources?: Source[];
        safety?: { text: string };
        speech?: Message["speech"];
      };
      if (!data.ok || !data.answer) {
        setError(data.error ?? "تعذّر الاتصال. حاول مرة أخرى.");
        return;
      }
      setMessages((list) => [
        ...list,
        {
          id: nextId.current++,
          role: "assistant",
          text: data.answer!,
          sources: data.sources,
          safety: data.safety?.text,
          speech: data.speech,
        },
      ]);
    } catch {
      setError("تعذّر الاتصال. تحقق من الإنترنت وحاول مرة أخرى.");
    } finally {
      setBusy(false);
    }
  };

  const listen = async (message: Message) => {
    if (speaking === message.id) {
      playerRef.current?.player.stop();
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      setSpeaking(null);
      return;
    }
    playerRef.current?.player.stop();
    setSpeaking(message.id);
    let outcome: "done" | "stopped" | "failed" = "failed";
    if (message.speech) {
      try {
        if (!playerRef.current) {
          const Ctx =
            window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          const ctx = new Ctx();
          playerRef.current = { ctx, player: new Player(ctx) };
        }
        outcome = await playerRef.current.player.playStream("/api/family-lawyer/voice", message.speech);
      } catch {
        outcome = "failed";
      }
    }
    if (outcome === "failed" && "speechSynthesis" in window) {
      // الصوت البشري غير متاح الآن (الحصة المجانية): صوت الجهاز احتياطًا
      await new Promise<void>((resolve) => {
        const synth = window.speechSynthesis;
        synth.cancel();
        const utterance = new SpeechSynthesisUtterance(message.speech?.text ?? message.text);
        utterance.lang = "ar-SA";
        utterance.rate = 0.95;
        const voice = bestDeviceVoice(synth.getVoices());
        if (voice) utterance.voice = voice;
        utterance.onend = () => resolve();
        utterance.onerror = () => resolve();
        synth.speak(utterance);
      });
    }
    setSpeaking((current) => (current === message.id ? null : current));
  };

  return (
    <div className="flex flex-col">
      <div
        ref={listRef}
        className="max-h-[26rem] min-h-[16rem] space-y-3 overflow-y-auto rounded-2xl bg-slate-50 p-3"
        aria-live="polite"
        aria-busy={busy}
      >
        {messages.map((message) =>
          message.role === "user" ? (
            <p key={message.id} className="ms-auto max-w-[85%] rounded-2xl rounded-ee-md bg-brand-900 px-4 py-2.5 text-sm leading-relaxed text-white">
              {message.text}
            </p>
          ) : (
            <div key={message.id} className="max-w-[92%] rounded-2xl rounded-es-md border border-brand-200 bg-white px-4 py-3 text-sm leading-relaxed text-slate-800">
              {message.safety && (
                <p className="mb-2 rounded-xl bg-rose-50 px-3 py-2 font-bold text-rose-800">{message.safety}</p>
              )}
              <p>{message.text}</p>
              {message.sources && message.sources.length > 0 && (
                <details className="mt-2">
                  <summary className="text-xs font-bold text-gold-700">
                    المواد المستند إليها ({message.sources.length})
                  </summary>
                  <ul className="mt-2 space-y-2">
                    {message.sources.map((source) => (
                      <li key={source.id} className="legal-box !px-3 !py-2 text-xs leading-relaxed text-slate-700">
                        <span className="font-bold text-slate-900">{source.cite}</span>
                        {source.section && <span className="text-slate-500"> — {source.section}</span>}
                        <p className="mt-1 line-clamp-4">{source.text}</p>
                        {source.url && (
                          <a href={source.url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block font-bold text-brand-700 underline">
                            النص في البوابة القانونية
                          </a>
                        )}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {message.id !== 0 && (
                <button
                  type="button"
                  onClick={() => void listen(message)}
                  className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-brand-700"
                >
                  <SpeakerIcon />
                  {speaking === message.id ? "إيقاف الصوت" : "استمع للجواب"}
                </button>
              )}
            </div>
          ),
        )}
        {busy && (
          <p className="max-w-[60%] rounded-2xl border border-brand-200 bg-white px-4 py-2.5 text-sm text-slate-500">
            يراجع الأنظمة…
          </p>
        )}
      </div>

      {messages.length === 1 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {SUGGESTIONS.map((text) => (
            <button key={text} type="button" onClick={() => void send(text)} className="pill border border-brand-200 !text-xs">
              {text}
            </button>
          ))}
        </div>
      )}

      {error && <p className="mt-3 text-sm font-bold text-rose-700">{error}</p>}

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void send(draft);
        }}
        className="mt-3 flex items-end gap-2"
      >
        <label htmlFor="ai-lawyer-draft" className="sr-only">
          سؤالك
        </label>
        <textarea
          id="ai-lawyer-draft"
          rows={2}
          maxLength={700}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send(draft);
            }
          }}
          placeholder={gender === "f" ? "اكتبي سؤالكِ بدون أسماء أو أرقام هوية…" : "اكتب سؤالك بدون أسماء أو أرقام هوية…"}
          className="field flex-1 resize-none"
        />
        <button type="submit" disabled={busy || !draft.trim()} className="btn-brand !px-5 disabled:opacity-40">
          أرسل
        </button>
      </form>
      <div className="mt-3 flex items-center justify-between text-xs text-slate-500">
        <span>الإجابة استرشادية، والقرار للمحكمة.</span>
        <button type="button" onClick={onClose} className="font-bold text-brand-700">
          إنهاء المحادثة
        </button>
      </div>
    </div>
  );
}

function SpeakerIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11 5 6 9H3v6h3l5 4V5Zm4.5 3.5a5 5 0 0 1 0 7m2.5-10a9 9 0 0 1 0 13" />
    </svg>
  );
}
