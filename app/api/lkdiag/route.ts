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
    secretInnerWhitespace: /\s/.test(secret.trim()),
    secretAlnumOnly: /^[A-Za-z0-9]+$/.test(secret),
    secretOtherChars: Array.from(new Set(secret.replace(/[A-Za-z0-9]/g, "").split(""))).map((c) => c.charCodeAt(0)),
    secretContainsKey: key.length > 0 && secret.includes(key),
    secretStartsAPI: secret.startsWith("API"),
    secretHalvesEqual: secret.length % 2 === 0 && secret.slice(0, secret.length / 2) === secret.slice(secret.length / 2),
    agentSecretLen: (process.env.EXPERIMENT_AGENT_SECRET ?? "").length,
    dispatch,
  });
}
