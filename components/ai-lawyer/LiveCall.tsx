"use client";

import { useEffect, useRef, useState } from "react";
import { LogoMark } from "@/components/Logo";
import type { Gender } from "@/components/ai-lawyer/AiLawyer";

/**
 * المكالمة الحية (صوت أو فيديو) مع ترجمة حية تحت الصورة.
 *
 * - المساعد يظهر بشعار المنصة المتحرك مع صوته، أو بوجه مولَّد (Protoface) في الفيديو إن فُعّل في
 *   الوكيل؛ وشارة «مساعد آلي» ظاهرة دائمًا.
 * - في الفيديو: كاميرا الزائر معاينة محلية فقط ولا تُرسل إلى أي خادم.
 * - الترجمة: الوكيل الصوتي ينشر نص ما يقوله هو والمتصل (موضوع lk.transcription)،
 *   فيظهر سطرًا بسطر أثناء الكلام. والمواد المستند إليها تصل بموضوع mn.sources.
 * - مكتبة LiveKit تُحمَّل عند بدء المكالمة فقط، فلا تثقل الصفحة الرئيسية.
 */

type Phase = "connecting" | "waiting" | "live" | "ended";

interface Line {
  segment: string;
  who: "agent" | "user";
  text: string;
  final: boolean;
}

interface Cite {
  cite: string;
  url: string;
}

const MAX_SECONDS = 15 * 60;

function clock(seconds: number): string {
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export default function LiveCall({
  mode,
  gender,
  onClose,
}: {
  mode: "video" | "voice";
  gender: Gender;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<Phase>("connecting");
  const [error, setError] = useState("");
  const [muted, setMuted] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [lines, setLines] = useState<Line[]>([]);
  const [cites, setCites] = useState<Cite[]>([]);
  const [agentTalking, setAgentTalking] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const cameraRef = useRef<HTMLVideoElement>(null);
  // وجه المساعد المرئي (إن فُعّل في الوكيل): فيديو يصل من الغرفة ويحل محل الشعار
  const avatarRef = useRef<HTMLVideoElement>(null);
  const [hasAvatar, setHasAvatar] = useState(false);
  const orbRef = useRef<HTMLSpanElement>(null);
  const cleanupRef = useRef<() => void>(() => {});
  const micRef = useRef<((on: boolean) => Promise<unknown>) | null>(null);
  const startedRef = useRef(false);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void start();
    return () => cleanupRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (phase !== "live" && phase !== "waiting") return;
    const timer = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [phase]);

  const upsertLine = (line: Line) =>
    setLines((list) => {
      const index = list.findIndex((item) => item.segment === line.segment);
      if (index === -1) return [...list, line].slice(-40);
      const copy = list.slice();
      copy[index] = line;
      return copy;
    });

  async function start() {
    setError("");
    let session: { ok?: boolean; error?: string; url?: string; token?: string } = {};
    try {
      const response = await fetch("/api/experiment/video-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gender, mode }),
      });
      session = await response.json().catch(() => ({}));
    } catch {
      session = { ok: false };
    }
    if (!session.ok || !session.url || !session.token) {
      setError(session.error ?? "تعذّر بدء المكالمة الآن.");
      setPhase("ended");
      return;
    }

    try {
      const { Room, RoomEvent, Track } = await import("livekit-client");
      const room = new Room({ adaptiveStream: true, dynacast: true });
      const Ctx =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      const audioContext = new Ctx();
      let frame = 0;
      let camera: MediaStream | null = null;
      const attached: HTMLMediaElement[] = [];

      room.on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind === Track.Kind.Video) {
          if (avatarRef.current) track.attach(avatarRef.current);
          setHasAvatar(true);
          return;
        }
        if (track.kind !== Track.Kind.Audio) return;
        const element = track.attach();
        element.style.display = "none";
        document.body.appendChild(element);
        attached.push(element);
        setPhase("live");
        // الشعار يتفاعل مع صوت المساعد: حلقة تتسع مع ارتفاع الصوت
        const analyser = audioContext.createAnalyser();
        analyser.fftSize = 256;
        audioContext.createMediaStreamSource(new MediaStream([track.mediaStreamTrack])).connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        let talking = false;
        const tick = () => {
          analyser.getByteTimeDomainData(data);
          let peak = 0;
          for (const value of data) peak = Math.max(peak, Math.abs(value - 128));
          if (orbRef.current) orbRef.current.style.transform = `scale(${1 + Math.min(0.3, peak / 100)})`;
          const now = peak > 6;
          if (now !== talking) {
            talking = now;
            setAgentTalking(now);
          }
          frame = requestAnimationFrame(tick);
        };
        tick();
      });

      // الترجمة الحية: كل مقطع كلام له معرّف؛ يُحدَّث نصه أثناء الكلام حتى يكتمل
      room.registerTextStreamHandler("lk.transcription", async (reader, participant) => {
        const attributes = reader.info.attributes ?? {};
        const segment = attributes["lk.segment_id"] ?? reader.info.id;
        const trackId = attributes["lk.transcribed_track_id"] ?? "";
        const localTracks = [...room.localParticipant.trackPublications.keys()];
        const who: Line["who"] =
          participant.identity === room.localParticipant.identity || localTracks.includes(trackId) ? "user" : "agent";
        let text = "";
        for await (const chunk of reader) {
          text += chunk;
          upsertLine({ segment, who, text: text.trim(), final: false });
        }
        upsertLine({ segment, who, text: text.trim(), final: true });
      });

      // المواد النظامية التي استند إليها الجواب الأخير
      room.registerTextStreamHandler("mn.sources", async (reader) => {
        try {
          const parsed = JSON.parse(await reader.readAll()) as Cite[];
          if (Array.isArray(parsed)) setCites(parsed.filter((c) => typeof c?.cite === "string").slice(0, 6));
        } catch {
          // حمولة غير صالحة — تُتجاهل
        }
      });

      room.on(RoomEvent.TrackUnsubscribed, (track) => {
        if (track.kind === Track.Kind.Video) {
          track.detach();
          setHasAvatar(false);
        }
      });

      room.on(RoomEvent.Disconnected, () => setPhase("ended"));

      await room.connect(session.url, session.token);
      await audioContext.resume().catch(() => {});
      await room.localParticipant.setMicrophoneEnabled(true);
      setPhase((current) => (current === "connecting" ? "waiting" : current));

      if (mode === "video") {
        // معاينة محلية فقط: لا تُنشر صورتك إلى الغرفة ولا تصل إلى أي خادم
        try {
          camera = await navigator.mediaDevices.getUserMedia({ video: { width: 480, height: 360, facingMode: "user" } });
          if (cameraRef.current) cameraRef.current.srcObject = camera;
        } catch {
          // بلا كاميرا — تكمل المكالمة صوتًا
        }
      }

      cleanupRef.current = () => {
        cancelAnimationFrame(frame);
        camera?.getTracks().forEach((track) => track.stop());
        attached.forEach((element) => element.remove());
        room.unregisterTextStreamHandler("lk.transcription");
        room.unregisterTextStreamHandler("mn.sources");
        void room.disconnect();
        void audioContext.close().catch(() => {});
      };
      micRef.current = (on) => room.localParticipant.setMicrophoneEnabled(on);
    } catch {
      setError("تعذّر الاتصال بخدمة المكالمات. تأكد من إذن الميكروفون وحاول مرة أخرى.");
      setPhase("ended");
    }
  }

  useEffect(() => {
    if (seconds >= MAX_SECONDS + 15) end();
  }, [seconds]);

  const toggleMute = async () => {
    await micRef.current?.(muted);
    setMuted(!muted);
  };

  function end() {
    cleanupRef.current();
    cleanupRef.current = () => {};
    setPhase("ended");
  }

  const agentLine = [...lines].reverse().find((line) => line.who === "agent");
  const userLine = [...lines].reverse().find((line) => line.who === "user");
  const status =
    phase === "connecting"
      ? "جارٍ الاتصال…"
      : phase === "waiting"
        ? "المحامي الاصطناعي يدخل المكالمة…"
        : phase === "ended"
          ? "انتهت المكالمة"
          : agentTalking
            ? "يتكلم الآن"
            : gender === "f"
              ? "يسمعكِ — تكلّمي بطبيعتكِ، وقاطعيه متى شئتِ"
              : "يسمعك — تكلّم بطبيعتك، وقاطعه متى شئت";

  return (
    <div>
      {/* المسرح: الشعار المتحرك للمساعد، ومعاينة كاميرا الزائر في الفيديو، والترجمة أسفله */}
      <div className="hero-ink overflow-hidden rounded-2xl text-white">
        <div className={`relative flex ${hasAvatar ? "min-h-[20rem]" : "min-h-[15rem]"} flex-col items-center justify-center px-4 pb-4 pt-6`}>
          <span className="absolute left-3 top-3 z-10 rounded-full bg-black/30 px-2.5 py-0.5 text-xs font-bold tabular-nums text-white/80" dir="ltr">
            {clock(seconds)}
          </span>
          <span className="absolute right-3 top-3 z-10 rounded-full bg-black/30 px-2.5 py-0.5 text-[11px] font-bold text-gold-300">
            مساعد آلي
          </span>
          {/* وجه المساعد: يملأ المسرح حين يصل، والشعار تحته احتياطًا */}
          <video
            ref={avatarRef}
            autoPlay
            playsInline
            muted
            aria-label="وجه المحامي الاصطناعي (مساعد آلي)"
            className={`absolute inset-0 h-full w-full object-cover ${hasAvatar && phase !== "ended" ? "" : "hidden"}`}
          />
          <span
            ref={orbRef}
            className={`${hasAvatar ? "hidden" : "flex"} h-28 w-28 items-center justify-center rounded-full bg-white/10 ring-4 transition-transform duration-75 ${
              agentTalking ? "ring-gold-300" : "ring-white/20"
            }`}
          >
            <LogoMark className="h-16 w-auto" />
          </span>
          <p className={`${hasAvatar ? "sr-only" : "mt-3"} text-sm font-bold text-gold-200`} aria-live="polite">
            {status}
          </p>
          {mode === "video" && phase !== "ended" && (
            <video
              ref={cameraRef}
              autoPlay
              muted
              playsInline
              aria-label="معاينة كاميرتك (لا تُرسل)"
              className="absolute bottom-3 end-3 z-10 h-24 w-32 rounded-xl border border-white/20 bg-black/40 object-cover [transform:scaleX(-1)]"
            />
          )}
        </div>

        {/* الترجمة الحية */}
        <div className="min-h-[6.5rem] border-t border-white/10 bg-black/35 px-4 py-3 text-center" aria-live="polite">
          {agentLine ? (
            <p className="text-[1.05rem] font-semibold leading-relaxed text-white">
              <span className="sr-only">المحامي الاصطناعي: </span>
              {agentLine.text}
            </p>
          ) : (
            <p className="text-sm text-white/50">ستظهر هنا ترجمة ما يُقال في المكالمة.</p>
          )}
          {userLine && (
            <p className="mt-1.5 text-sm leading-relaxed text-white/65">
              <span className="font-bold text-white/80">أنت: </span>
              {userLine.text}
            </p>
          )}
        </div>
      </div>

      {cites.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
          <span className="font-bold text-slate-600">استند إلى:</span>
          {cites.map((item) =>
            item.url ? (
              <a key={item.cite} href={item.url} target="_blank" rel="noopener noreferrer" className="badge bg-gold-100 text-brand-900 underline">
                {item.cite}
              </a>
            ) : (
              <span key={item.cite} className="badge bg-gold-100 text-brand-900">
                {item.cite}
              </span>
            ),
          )}
        </div>
      )}

      {error && <p className="mt-3 text-sm font-bold text-rose-700">{error}</p>}

      <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
        {phase === "ended" ? (
          <button type="button" onClick={onClose} className="btn-brand">
            رجوع
          </button>
        ) : (
          <>
            <button type="button" onClick={() => void toggleMute()} className="btn-ghost !py-2" aria-pressed={muted}>
              {muted ? "إلغاء الكتم" : "كتم الميكروفون"}
            </button>
            <button type="button" onClick={end} className="rounded-xl bg-rose-700 px-6 py-2.5 text-sm font-bold text-white">
              إنهاء المكالمة
            </button>
          </>
        )}
        {lines.length > 0 && (
          <button type="button" onClick={() => setShowLog(!showLog)} className="text-xs font-bold text-brand-700">
            {showLog ? "إخفاء نص المكالمة" : "عرض نص المكالمة كاملًا"}
          </button>
        )}
      </div>

      {showLog && (
        <ol className="mt-3 max-h-64 space-y-2 overflow-y-auto rounded-2xl bg-slate-50 p-3 text-sm leading-relaxed">
          {lines.map((line) => (
            <li key={line.segment} className={line.who === "user" ? "text-slate-600" : "text-slate-900"}>
              <span className="font-bold">{line.who === "user" ? "أنت" : "المحامي الاصطناعي"}: </span>
              {line.text}
            </li>
          ))}
        </ol>
      )}
      <p className="mt-3 text-center text-xs text-slate-500">
        نص المكالمة في صفحتك فقط ويزول بإغلاقها. المدة القصوى 15 دقيقة. الإجابة استرشادية، والقرار للمحكمة.
      </p>
    </div>
  );
}
