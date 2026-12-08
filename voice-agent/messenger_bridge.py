"""
جسر مكالمات ماسنجر ↔ الوكيل الصوتي (تجريبي، غير مجرَّب مع مكالمة حقيقية).

لماذا: LiveKit يوفّر موصّلًا جاهزًا لمكالمات واتساب، ولا يوفّر مثله لماسنجر. هذا الجسر
يقوم بدوره: يقبل مكالمة ماسنجر الصوتية التي بدأها المستخدم (WebRTC مع Meta)، ويُدخل
صوت المتصل غرفة LiveKit مع الوكيل نفسه (agent.py)، ويعيد صوت الوكيل إلى المتصل.

المسار:
  Meta ── ويب هوك calls ──► الموقع /api/experiment/messenger ──► هذا الجسر /messenger/connect
  الجسر: ينشئ عرض SDP ← يقبل المكالمة عبر Graph API ← يطبّق جواب Meta ← يفتح غرفة LiveKit
         ← يستدعي الوكيل ← ينقل الصوت في الاتجاهين حتى ينهي أحد الطرفين أو تنتهي المدة.

قواعد المالك مطبّقة: لا اتصال صادر (الجسر لا يبدأ مكالمة أبدًا، يقبل فقط ما يرسله الموقع
بعد تحققه من الحدث)، لا تسجيل ولا نص، والسجل مجهّل (المدة والنتيجة).

التشغيل (على خادم له عنوان عام ومنافذ UDP مفتوحة، ويُفضَّل داخل المملكة):
  python messenger_bridge.py          # يستمع على BRIDGE_PORT (افتراضيًا 8089)
ثم ضع عنوانه العام في متغير الموقع MESSENGER_BRIDGE_URL.

ما لم يُتحقق منه (بصراحة): شكل رد Graph API عند القبول (sdp_response / sdp_renegotiation)
مكتوب من ملخص الوثائق، وكذلك الحقول. أول مكالمة حقيقية ستكشف ما يلزم تعديله.
"""

import asyncio
import fractions
import json
import logging
import os
import secrets
import time

import av
import httpx
from aiohttp import web
from aiortc import MediaStreamTrack, RTCConfiguration, RTCIceServer, RTCPeerConnection, RTCSessionDescription
from dotenv import load_dotenv
from livekit import api, rtc

load_dotenv(".env.local")

logger = logging.getLogger("messenger-bridge")
logging.basicConfig(level=logging.INFO)

SECRET = os.getenv("EXPERIMENT_AGENT_SECRET", "")
PAGE_ID = os.getenv("MESSENGER_PAGE_ID", "")
PAGE_TOKEN = os.getenv("MESSENGER_PAGE_TOKEN", "")
GRAPH = f"https://graph.facebook.com/{os.getenv('MESSENGER_GRAPH_VERSION', 'v27.0')}"
LIVEKIT_URL = os.getenv("LIVEKIT_URL", "")
LIVEKIT_API_KEY = os.getenv("LIVEKIT_API_KEY", "")
LIVEKIT_API_SECRET = os.getenv("LIVEKIT_API_SECRET", "")
AGENT_NAME = os.getenv("LIVEKIT_AGENT_NAME", "mohami-agent")
MAX_CALL_SECONDS = int(os.getenv("MAX_CALL_SECONDS", "900"))
PORT = int(os.getenv("BRIDGE_PORT", "8089"))
STUN = os.getenv("BRIDGE_STUN", "stun:stun.l.google.com:19302")

RATE = 48_000
SAMPLES = 960  # 20ms


class AgentAudioTrack(MediaStreamTrack):
    """صوت الوكيل إلى المتصل: إطارات 20ms بسرعة الزمن الحقيقي، وصمت إن لم يتكلم."""

    kind = "audio"

    def __init__(self) -> None:
        super().__init__()
        self.queue: asyncio.Queue[bytes] = asyncio.Queue(maxsize=500)
        self._pending = b""
        self._start: float | None = None
        self._pts = 0

    def push(self, pcm: bytes) -> None:
        self._pending += pcm
        size = SAMPLES * 2
        while len(self._pending) >= size:
            chunk, self._pending = self._pending[:size], self._pending[size:]
            if self.queue.full():
                self.queue.get_nowait()
            self.queue.put_nowait(chunk)

    async def recv(self) -> av.AudioFrame:
        if self._start is None:
            self._start = time.time()
        else:
            self._pts += SAMPLES
            wait = self._start + self._pts / RATE - time.time()
            if wait > 0:
                await asyncio.sleep(wait)
        try:
            chunk = self.queue.get_nowait()
        except asyncio.QueueEmpty:
            chunk = b"\x00" * SAMPLES * 2
        frame = av.AudioFrame(format="s16", layout="mono", samples=SAMPLES)
        frame.planes[0].update(chunk)
        frame.sample_rate = RATE
        frame.pts = self._pts
        frame.time_base = fractions.Fraction(1, RATE)
        return frame


class CallSession:
    def __init__(self, call_id: str) -> None:
        self.call_id = call_id
        self.room_name = f"ms-{secrets.token_hex(6)}"
        self.pc = RTCPeerConnection(RTCConfiguration(iceServers=[RTCIceServer(urls=STUN)] if STUN else []))
        self.outgoing = AgentAudioTrack()
        self.source = rtc.AudioSource(RATE, 1)
        self.room = rtc.Room()
        self.tasks: list[asyncio.Task] = []
        self.started = time.monotonic()
        self.closed = False

    # ---------------------------- Meta (WebRTC) ----------------------------

    async def accept(self) -> None:
        self.pc.addTrack(self.outgoing)

        @self.pc.on("track")
        def on_track(track: MediaStreamTrack) -> None:
            if track.kind == "audio":
                self.tasks.append(asyncio.create_task(self._caller_to_room(track)))

        @self.pc.on("connectionstatechange")
        async def on_state() -> None:
            if self.pc.connectionState in ("failed", "closed"):
                await self.close("webrtc-" + self.pc.connectionState)

        # aiortc يجمع مرشّحات الاتصال كلها قبل اكتمال الوصف المحلي، فيصل العرض كاملًا
        await self.pc.setLocalDescription(await self.pc.createOffer())
        payload = {
            "platform": "messenger",
            "call_id": self.call_id,
            "action": "accept",
            "session": {"sdp_type": "offer", "sdp": self.pc.localDescription.sdp},
        }
        async with httpx.AsyncClient(timeout=20) as client:
            response = await client.post(
                f"{GRAPH}/{PAGE_ID}/calls",
                headers={"Authorization": f"Bearer {PAGE_TOKEN}"},
                json=payload,
            )
        if response.status_code != 200:
            raise RuntimeError(f"accept-failed-{response.status_code}")
        data = response.json()

        answer = _sdp(data.get("sdp_response"), "answer")
        if not answer:
            raise RuntimeError("accept-no-answer")
        await self.pc.setRemoteDescription(answer)

        # الوثائق: إن وصل عرض إعادة تفاوض فطبّقه بعد الجواب ثم أعد توليد الجواب المحلي
        renegotiation = _sdp(data.get("sdp_renegotiation"), "offer")
        if renegotiation:
            await self.pc.setRemoteDescription(renegotiation)
            await self.pc.setLocalDescription(await self.pc.createAnswer())

    async def _caller_to_room(self, track: MediaStreamTrack) -> None:
        resampler = av.AudioResampler(format="s16", layout="mono", rate=RATE)
        while not self.closed:
            try:
                frame = await track.recv()
            except Exception:
                break
            for out in resampler.resample(frame):
                pcm = bytes(out.planes[0])[: out.samples * 2]
                await self.source.capture_frame(rtc.AudioFrame(pcm, RATE, 1, out.samples))

    # ------------------------------- LiveKit -------------------------------

    async def join_room(self) -> None:
        token = (
            api.AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET)
            .with_identity("caller")
            .with_name("caller")
            .with_grants(api.VideoGrants(room_join=True, room=self.room_name, can_publish=True, can_subscribe=True))
            .to_jwt()
        )

        @self.room.on("track_subscribed")
        def on_subscribed(track: rtc.Track, *_: object) -> None:
            if track.kind == rtc.TrackKind.KIND_AUDIO:
                self.tasks.append(asyncio.create_task(self._room_to_caller(track)))

        @self.room.on("disconnected")
        def on_disconnected(*_: object) -> None:
            asyncio.create_task(self.close("room-disconnected"))

        await self.room.connect(LIVEKIT_URL, token)
        local = rtc.LocalAudioTrack.create_audio_track("caller-audio", self.source)
        await self.room.local_participant.publish_track(
            local, rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE)
        )
        async with api.LiveKitAPI(LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET) as lk:
            await lk.agent_dispatch.create_dispatch(
                api.CreateAgentDispatchRequest(
                    agent_name=AGENT_NAME, room=self.room_name, metadata=json.dumps({"mode": "messenger"})
                )
            )

    async def _room_to_caller(self, track: rtc.Track) -> None:
        stream = rtc.AudioStream(track, sample_rate=RATE, num_channels=1)
        async for event in stream:
            if self.closed:
                break
            self.outgoing.push(bytes(event.frame.data))
        await stream.aclose()

    # -------------------------------- الإنهاء --------------------------------

    async def watchdog(self) -> None:
        await asyncio.sleep(MAX_CALL_SECONDS + 10)
        await self.close("limit")

    async def close(self, reason: str) -> None:
        if self.closed:
            return
        self.closed = True
        SESSIONS.pop(self.call_id, None)
        for task in self.tasks:
            task.cancel()
        try:
            await self.pc.close()
        except Exception:
            pass
        try:
            await self.room.disconnect()
            async with api.LiveKitAPI(LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET) as lk:
                await lk.room.delete_room(api.DeleteRoomRequest(room=self.room_name))
        except Exception:
            pass
        if reason not in ("terminate", "webrtc-closed"):
            # المكالمة انتهت من جهتنا: نخبر Meta حتى لا تبقى معلّقة عند المتصل
            try:
                async with httpx.AsyncClient(timeout=10) as client:
                    await client.post(
                        f"{GRAPH}/{PAGE_ID}/calls",
                        headers={"Authorization": f"Bearer {PAGE_TOKEN}"},
                        json={"platform": "messenger", "call_id": self.call_id, "action": "terminate"},
                    )
            except Exception:
                pass
        # سجل مجهّل: بلا معرّف ولا نص
        logger.info("call outcome=%s seconds=%d", reason, int(time.monotonic() - self.started))


def _sdp(value: object, default_type: str) -> RTCSessionDescription | None:
    """رد Meta قد يحمل الوصف نصًا مباشرة أو كائنًا {sdp_type, sdp}."""
    if isinstance(value, str) and value.strip():
        return RTCSessionDescription(sdp=value, type=default_type)
    if isinstance(value, dict) and isinstance(value.get("sdp"), str):
        return RTCSessionDescription(sdp=value["sdp"], type=str(value.get("sdp_type") or default_type))
    return None


SESSIONS: dict[str, CallSession] = {}


def _authorized(request: web.Request) -> bool:
    given = request.headers.get("Authorization", "").removeprefix("Bearer ").strip()
    return len(SECRET) >= 24 and secrets.compare_digest(given, SECRET)


async def connect(request: web.Request) -> web.Response:
    if not _authorized(request):
        return web.json_response({"ok": False}, status=404)
    if os.getenv("EXPERIMENT_VOICE") != "1":
        return web.json_response({"ok": False}, status=404)
    body = await request.json()
    call_id = str(body.get("call_id", ""))[:200]
    if not call_id or call_id in SESSIONS:
        return web.json_response({"ok": False}, status=400)
    session = CallSession(call_id)
    SESSIONS[call_id] = session
    try:
        await session.accept()
        await session.join_room()
        session.tasks.append(asyncio.create_task(session.watchdog()))
        logger.info("call outcome=accepted")
        return web.json_response({"ok": True})
    except Exception as error:  # noqa: BLE001 — السبب يُسجَّل بلا بيانات المتصل
        logger.warning("call outcome=accept-error reason=%s", type(error).__name__ + ":" + str(error)[:80])
        await session.close("accept-error")
        return web.json_response({"ok": False}, status=502)


async def terminate(request: web.Request) -> web.Response:
    if not _authorized(request):
        return web.json_response({"ok": False}, status=404)
    body = await request.json()
    session = SESSIONS.get(str(body.get("call_id", "")))
    if session:
        await session.close("terminate")
    return web.json_response({"ok": True})


async def health(_: web.Request) -> web.Response:
    return web.json_response({"ok": True, "calls": len(SESSIONS)})


def main() -> None:
    app = web.Application(client_max_size=64 * 1024)
    app.add_routes(
        [
            web.post("/messenger/connect", connect),
            web.post("/messenger/terminate", terminate),
            web.get("/health", health),
        ]
    )
    web.run_app(app, port=PORT)


if __name__ == "__main__":
    main()
