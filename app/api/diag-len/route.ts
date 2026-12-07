// فحص مؤقت: أطوال فقط، لا قيم. يُحذف فور الانتهاء.
export const dynamic = "force-dynamic";

export async function GET() {
  const pw = process.env.ADMIN_PASSWORD ?? "";
  const sec = process.env.ADMIN_SESSION_SECRET ?? "";
  return Response.json({
    passwordLength: pw.length,
    passwordTrimmedLength: pw.trim().length,
    passwordAsciiOnly: /^[\x21-\x7e]*$/.test(pw),
    sessionSecretLength: sec.length,
    aiAnalysisDisabled: process.env.AI_ANALYSIS_DISABLED ?? null,
    commit: (process.env.VERCEL_GIT_COMMIT_SHA ?? "").slice(0, 7),
  });
}
