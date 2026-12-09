// مسار تشخيص مؤقت: أطوال وأشكال فقط، لا قيم. يُحذف فور الانتهاء.
import { NextResponse } from "next/server";
import { dispatchAgent } from "@/lib/experiment/livekit";

export const dynamic = "force-dynamic";

export async function GET() {
  const url = process.env.LIVEKIT_URL ?? "";
  const key = process.env.LIVEKIT_API_KEY ?? "";
  const secret = process.env.LIVEKIT_API_SECRET ?? "";
  let dispatch = "ok";
  try {
    await dispatchAgent(`diag-${Date.now()}`, { mode: "diag" });
  } catch (error) {
    dispatch = error instanceof Error ? error.message.slice(0, 120) : "error";
  }
  return NextResponse.json({
    urlLen: url.length,
    urlScheme: url.split("://")[0],
    urlEndsLivekitCloud: /\.livekit\.cloud\/?$/.test(url.trim()),
    urlHasSpaces: url !== url.trim(),
    keyLen: key.length,
    keyStartsAPI: key.startsWith("API"),
    keyHasSpaces: key !== key.trim(),
    secretLen: secret.length,
    secretHasSpaces: secret !== secret.trim(),
    agentSecretLen: (process.env.EXPERIMENT_AGENT_SECRET ?? "").length,
    dispatch,
  });
}
