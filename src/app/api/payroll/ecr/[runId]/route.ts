import { exportPayrollEcr } from "@/lib/payroll/server";

export async function GET(request: Request, context: { params: Promise<{ runId: string }> }) {
  try {
    const { runId } = await context.params;
    const file = await exportPayrollEcr(request, runId);
    return new Response(file.content, {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "content-disposition": `attachment; filename="${file.filename}"`,
        "cache-control": "no-store",
      },
    });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "Unable to generate EPFO ECR";
    return Response.json({ error: message }, { status: message === "Unauthorized" ? 401 : 400 });
  }
}
