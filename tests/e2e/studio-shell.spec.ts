import { expect, test } from "@playwright/test";

const ROUTES = [
  { label: "Today", path: "/", heading: "Today" },
  { label: "Songs & Lessons", path: "/songs", heading: "Songs & Lessons" },
  { label: "Drills", path: "/drills", heading: "Drills" },
  { label: "Improv", path: "/improv", heading: "Improv" },
  { label: "Progress", path: "/progress", heading: "Progress" },
  { label: "Audio & Settings", path: "/settings", heading: "Audio & Settings" },
] as const;

test.describe("Guitar Home Studio Shell (M0)", () => {
  test("serves Cross-Origin Isolation headers and healthy 21-entity SQLite API", async ({
    page,
    request,
  }) => {
    const response = await page.goto("/");
    expect(response).not.toBeNull();
    expect(response!.headers()["cross-origin-opener-policy"]).toBe("same-origin");
    expect(response!.headers()["cross-origin-embedder-policy"]).toBe("require-corp");

    const isolated = await page.evaluate(() => window.crossOriginIsolated);
    expect(isolated).toBe(true);

    const health = await request.get("/api/health");
    expect(health.ok()).toBe(true);
    const body = (await health.json()) as {
      ok: boolean;
      database: { entityCount: number; expectedEntityCount: number; migrationVersion: number };
      aiPolicy: { allowedProviders: string[] };
    };
    expect(body.ok).toBe(true);
    expect(body.database.migrationVersion).toBe(1);
    expect(body.database.entityCount).toBe(21);
    expect(body.database.expectedEntityCount).toBe(21);
    expect(body.aiPolicy.allowedProviders).not.toContain("anthropic");
  });

  test("navigates all six routes with shared transport state and zero console errors", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        errors.push(msg.text());
      }
    });

    await page.goto("/");
    await expect(page.getByTestId("transport-bar")).toBeVisible();
    await expect(page.getByTestId("ml-worker-status")).toBeVisible();

    // Adjust speed slider and start playback before switching routes
    await page.getByTestId("transport-speed").fill("75");
    await expect(page.getByTestId("transport-speed-value")).toHaveText("75%");
    await page.getByTestId("transport-play").click();
    await expect(page.getByTestId("transport-play")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    const nav = page.getByRole("navigation", { name: "Primary" });
    for (const route of ROUTES) {
      await nav.getByRole("link", { name: route.label }).click();
      await expect(page).toHaveURL(new RegExp(`${route.path === "/" ? "/$" : `${route.path}$`}`));
      await expect(page.getByRole("heading", { level: 1, name: route.heading })).toBeVisible();
      await expect(
        nav.getByRole("link", { name: route.label }),
      ).toHaveAttribute("aria-current", "page");

      // Persistent transport state stays intact across every route change
      await expect(page.getByTestId("transport-play")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(page.getByTestId("transport-speed-value")).toHaveText("75%");
    }

    expect(errors).toEqual([]);
  });

  test("handles global keyboard shortcuts without audio errors", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    await page.goto("/");
    // Focus body away from buttons/inputs
    await page.locator("h1").click();

    // Space toggles play/pause
    await page.keyboard.press("Space");
    await expect(page.getByTestId("transport-play")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.keyboard.press("Space");
    await expect(page.getByTestId("transport-play")).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    // ArrowRight / ArrowLeft scrub & [ / ] set loop bounds
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("transport-time")).toHaveText("0:10");
    await page.keyboard.press("[");

    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("transport-time")).toHaveText("0:20");
    await page.keyboard.press("]");

    await expect(page.getByTestId("transport-loop-range")).toHaveText("0:10-0:20");

    // L toggles loop
    await page.keyboard.press("l");
    await expect(page.getByTestId("transport-loop")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // M toggles metronome
    await page.keyboard.press("m");
    await expect(page.getByTestId("transport-metronome")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // ArrowLeft scrubs back 5s
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByTestId("transport-time")).toHaveText("0:15");

    expect(errors).toEqual([]);
  });

  test("keeps bottom transport bar pinned to viewport while scrolling long studio views", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });

    for (const route of ["/improv", "/drills", "/songs", "/settings"]) {
      await page.goto(route);
      await expect(page.getByTestId("transport-bar")).toBeVisible();

      const before = await page.evaluate(() => {
        const footer = document.querySelector('[data-testid="transport-bar"]');
        const rect = footer?.getBoundingClientRect();
        return {
          innerHeight: window.innerHeight,
          docScrollHeight: document.documentElement.scrollHeight,
          top: rect?.top ?? 0,
          bottom: rect?.bottom ?? 0,
        };
      });

      expect(before.docScrollHeight).toBeLessThanOrEqual(before.innerHeight + 1);
      expect(Math.round(before.bottom)).toBe(before.innerHeight);

      // Scroll main pane and attempt window scroll
      const after = await page.evaluate(() => {
        const main = document.querySelector("main");
        if (main) main.scrollTop = 600;
        window.scrollTo(0, 600);
        const footer = document.querySelector('[data-testid="transport-bar"]');
        const rect = footer?.getBoundingClientRect();
        return {
          windowScrollY: window.scrollY,
          top: rect?.top ?? 0,
          bottom: rect?.bottom ?? 0,
        };
      });

      expect(after.windowScrollY).toBe(0);
      expect(Math.round(after.top)).toBe(Math.round(before.top));
      expect(Math.round(after.bottom)).toBe(Math.round(before.bottom));
    }
  });
});
