import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/mobile",
    name: "Guitar Home — Practice Studio & Companion",
    short_name: "Guitar Home",
    description:
      "Electric guitar practice studio and mobile companion PWA for reviewing daily plans, progress trends, skill balance, saved lessons, and favorite improv phrases.",
    start_url: "/mobile",
    scope: "/",
    display: "standalone",
    orientation: "portrait-primary",
    background_color: "#141414",
    theme_color: "#141414",
    categories: ["music", "education", "productivity"],
    icons: [
      {
        src: "/icons/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
    shortcuts: [
      {
        name: "Today's Plan",
        short_name: "Today",
        url: "/mobile?tab=today",
      },
      {
        name: "Progress & Skills",
        short_name: "Progress",
        url: "/mobile?tab=progress",
      },
      {
        name: "Saved Lessons",
        short_name: "Lessons",
        url: "/mobile?tab=lessons",
      },
      {
        name: "Favorite Phrases",
        short_name: "Phrases",
        url: "/mobile?tab=phrases",
      },
    ],
  };
}
