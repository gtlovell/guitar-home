import { getProcessingJobManager } from "@/server/processing/job-runner";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ jobId: string }> },
) {
  const { jobId } = await context.params;
  const manager = getProcessingJobManager();
  const initial = manager.getJob(jobId);
  if (!initial) {
    return new Response(JSON.stringify({ error: "Job not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }

  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let keepaliveTimer: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (payload: unknown) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      };

      send(initial);
      if (initial.status === "completed" || initial.status === "failed") {
        controller.close();
        return;
      }

      unsubscribe = manager.subscribe(jobId, (snapshot) => {
        try {
          send(snapshot);
          if (snapshot.status === "completed" || snapshot.status === "failed") {
            if (keepaliveTimer) clearInterval(keepaliveTimer);
            unsubscribe?.();
            controller.close();
          }
        } catch {
          // Stream already closed
        }
      });

      keepaliveTimer = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": keepalive\n\n"));
        } catch {
          if (keepaliveTimer) clearInterval(keepaliveTimer);
        }
      }, 15_000);
    },
    cancel() {
      if (keepaliveTimer) clearInterval(keepaliveTimer);
      unsubscribe?.();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
