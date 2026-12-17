"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  AudioWaveform,
  CalendarCheck2,
  Compass,
  Keyboard,
  Menu,
  Music2,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Video,
  X,
} from "lucide-react";
import { useState } from "react";
import { useTransportStore } from "@/lib/transport/transport-store";

export interface NavRouteItem {
  href: string;
  label: string;
  shortLabel: string;
  icon: typeof CalendarCheck2;
}

export const STUDIO_NAV_ROUTES: readonly NavRouteItem[] = [
  { href: "/", label: "Today", shortLabel: "Today", icon: CalendarCheck2 },
  {
    href: "/songs",
    label: "Songs & Lessons",
    shortLabel: "Songs",
    icon: Music2,
  },
  { href: "/drills", label: "Drills", shortLabel: "Drills", icon: Activity },
  { href: "/improv", label: "Improv", shortLabel: "Improv", icon: Sparkles },
  {
    href: "/video",
    label: "Video Practice",
    shortLabel: "Video",
    icon: Video,
  },
  {
    href: "/progress",
    label: "Progress",
    shortLabel: "Progress",
    icon: Compass,
  },
  {
    href: "/mobile",
    label: "Mobile Companion",
    shortLabel: "Mobile",
    icon: Smartphone,
  },
  {
    href: "/settings",
    label: "Audio & Settings",
    shortLabel: "Audio",
    icon: SlidersHorizontal,
  },
] as const;

const KEYBOARD_SHORTCUTS = [
  { keys: ["Space"], action: "Play or pause transport" },
  { keys: ["L"], action: "Toggle A/B loop" },
  { keys: ["["], action: "Set loop start at playhead" },
  { keys: ["]"], action: "Set loop end at playhead" },
  { keys: ["←", "→"], action: "Scrub 5s (Shift for 1s)" },
  { keys: ["M"], action: "Toggle metronome" },
] as const;

function NavLinks({
  pathname,
  onNavigate,
}: {
  pathname: string;
  onNavigate?: () => void;
}) {
  return (
    <ul className="flex flex-col gap-1 p-0 m-0 list-none">
      {STUDIO_NAV_ROUTES.map((item) => {
        const isActive =
          item.href === "/"
            ? pathname === "/"
            : pathname === item.href || pathname.startsWith(`${item.href}/`);
        const Icon = item.icon;

        return (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={isActive ? "page" : undefined}
              onClick={onNavigate}
              className="group flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors duration-150"
              style={{
                backgroundColor: isActive
                  ? "var(--studio-surface-hover)"
                  : "transparent",
                color: isActive
                  ? "var(--studio-ink)"
                  : "var(--studio-ink-secondary)",
                border: isActive
                  ? "1px solid var(--studio-border-strong)"
                  : "1px solid transparent",
              }}
            >
              <Icon
                aria-hidden="true"
                className="h-4 w-4 shrink-0"
                style={{
                  color: isActive
                    ? "var(--studio-primary-text)"
                    : "var(--studio-ink-muted)",
                }}
              />
              <span className="truncate">{item.label}</span>
              {isActive ? (
                <span
                  aria-hidden="true"
                  className="ml-auto h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: "var(--studio-primary-text)" }}
                />
              ) : null}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function StudioNavRail() {
  const pathname = usePathname();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const mlWorkerStatus = useTransportStore((s) => s.mlWorkerStatus);

  const workerDotColor =
    mlWorkerStatus === "connected"
      ? "var(--studio-success)"
      : mlWorkerStatus === "checking"
        ? "var(--studio-warning)"
        : "var(--studio-ink-muted)";

  const workerLabel =
    mlWorkerStatus === "connected"
      ? "Connected"
      : mlWorkerStatus === "checking"
        ? "Checking worker..."
        : "Offline - Browser fallback";

  return (
    <>
      {/* Mobile / narrow viewport top bar */}
      <header
        className="flex items-center justify-between gap-2 px-4 py-2.5 lg:hidden print:hidden"
        style={{
          backgroundColor: "var(--studio-rail)",
          borderBottom: "1px solid var(--studio-border)",
        }}
      >
        <Link
          href="/"
          className="flex min-w-0 items-center gap-2 text-sm font-semibold tracking-tight"
          style={{ color: "var(--studio-ink)" }}
        >
          <span
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md"
            style={{
              backgroundColor: "var(--studio-primary)",
              color: "var(--studio-primary-fg)",
            }}
          >
            <AudioWaveform aria-hidden="true" className="h-4 w-4" />
          </span>
          <span className="truncate">Guitar Home</span>
        </Link>

        <div className="flex shrink-0 items-center gap-1.5">
          <Link
            href="/mobile"
            aria-current={pathname === "/mobile" ? "page" : undefined}
            data-testid="mobile-header-companion-link"
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium"
            style={{
              backgroundColor:
                pathname === "/mobile"
                  ? "var(--studio-primary)"
                  : "var(--studio-surface)",
              border: `1px solid ${
                pathname === "/mobile"
                  ? "var(--studio-primary)"
                  : "var(--studio-border)"
              }`,
              color:
                pathname === "/mobile"
                  ? "var(--studio-primary-fg)"
                  : "var(--studio-ink)",
            }}
          >
            <Smartphone aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Companion</span>
          </Link>

          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            aria-expanded={mobileMenuOpen}
            aria-controls="mobile-studio-nav"
            aria-label={mobileMenuOpen ? "Close navigation" : "Open navigation"}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink)",
            }}
          >
            {mobileMenuOpen ? (
              <X aria-hidden="true" className="h-4 w-4" />
            ) : (
              <Menu aria-hidden="true" className="h-4 w-4" />
            )}
            <span>Menu</span>
          </button>
        </div>
      </header>

      {mobileMenuOpen ? (
        <nav
          id="mobile-studio-nav"
          aria-label="Mobile studio navigation"
          className="px-3 py-3 lg:hidden print:hidden"
          style={{
            backgroundColor: "var(--studio-rail)",
            borderBottom: "1px solid var(--studio-border)",
          }}
        >
          <NavLinks
            pathname={pathname}
            onNavigate={() => setMobileMenuOpen(false)}
          />
        </nav>
      ) : null}

      {/* Desktop persistent left navigation rail */}
      <aside
        className="hidden lg:flex lg:w-[236px] lg:shrink-0 lg:flex-col lg:justify-between lg:overflow-y-auto print:hidden"
        style={{
          backgroundColor: "var(--studio-rail)",
          borderRight: "1px solid var(--studio-border)",
        }}
      >
        <div className="flex flex-col gap-5 p-4">
          <Link
            href="/"
            className="flex items-center gap-2.5 px-1 py-0.5"
            style={{ color: "var(--studio-ink)" }}
          >
            <span
              className="flex h-8 w-8 items-center justify-center rounded-lg"
              style={{
                backgroundColor: "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              <AudioWaveform aria-hidden="true" className="h-4 w-4" />
            </span>
            <span className="flex flex-col leading-tight">
              <span className="text-sm font-semibold tracking-tight">
                Guitar Home
              </span>
              <span
                className="text-xs"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Practice Studio
              </span>
            </span>
          </Link>

          <nav aria-label="Primary">
            <NavLinks pathname={pathname} />
          </nav>
        </div>

        {/* Subtle ML worker status & keyboard shortcuts footer */}
        <div
          className="flex flex-col gap-2.5 p-4"
          style={{ borderTop: "1px solid var(--studio-border)" }}
        >
          <Link
            href="/settings"
            data-testid="ml-worker-status"
            className="flex items-start gap-2.5 rounded-lg px-2.5 py-2 transition-colors duration-150"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <span
              aria-hidden="true"
              className="mt-1.5 h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: workerDotColor }}
            />
            <span className="flex min-w-0 flex-col">
              <span
                className="text-xs font-medium"
                style={{ color: "var(--studio-ink)" }}
              >
                ML Worker
              </span>
              <span
                className="truncate text-[11px]"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                {workerLabel}
              </span>
            </span>
          </Link>

          <button
            type="button"
            popoverTarget="studio-shortcuts-popover"
            popoverTargetAction="toggle"
            className="flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition-colors duration-150"
            style={{
              color: "var(--studio-ink-secondary)",
              backgroundColor: "transparent",
              border: "1px solid var(--studio-border)",
            }}
          >
            <span className="flex items-center gap-2">
              <Keyboard aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Shortcuts</span>
            </span>
            <kbd
              className="rounded px-1.5 py-0.5 font-mono text-[10px]"
              style={{
                backgroundColor: "var(--studio-surface)",
                color: "var(--studio-ink-muted)",
              }}
            >
              Space / L / M
            </kbd>
          </button>

          <div
            id="studio-shortcuts-popover"
            popover="auto"
            className="studio-popover w-[320px] max-w-[92vw]"
          >
            <div
              className="flex items-center justify-between px-4 py-3"
              style={{ borderBottom: "1px solid var(--studio-border)" }}
            >
              <span className="text-sm font-semibold">Transport shortcuts</span>
              <button
                type="button"
                popoverTarget="studio-shortcuts-popover"
                popoverTargetAction="hide"
                aria-label="Close shortcuts reference"
                className="rounded p-1"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            </div>
            <ul className="m-0 flex list-none flex-col gap-2 p-4">
              {KEYBOARD_SHORTCUTS.map((shortcut) => (
                <li
                  key={shortcut.action}
                  className="flex items-center justify-between gap-3 text-xs"
                >
                  <span style={{ color: "var(--studio-ink-secondary)" }}>
                    {shortcut.action}
                  </span>
                  <span className="flex items-center gap-1">
                    {shortcut.keys.map((key) => (
                      <kbd
                        key={key}
                        className="rounded px-1.5 py-0.5 font-mono text-[11px]"
                        style={{
                          backgroundColor: "var(--studio-surface)",
                          border: "1px solid var(--studio-border-strong)",
                          color: "var(--studio-ink)",
                        }}
                      >
                        {key}
                      </kbd>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </aside>
    </>
  );
}
