import { NextResponse } from "next/server";
import { getProcessingJobManager } from "@/server/processing/job-runner";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ jobId: string }> },
) {
  const { jobId } = await context.params;
  const job = getProcessingJobManager().getJob(jobId);
  if (!job) {
    return NextResponse.json({ error: "Processing job not found" }, { status: 404 });
  }
  return NextResponse.json({ job });
}
