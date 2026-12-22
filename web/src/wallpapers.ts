import { files, type Settings, type Wallpaper } from "./api";

export type Credit = { author: string; place: string; source: string; profile: string; donate?: string };

/** Wallpapers that come with Alba. The photos are freely licensed; the credit shows on the lock screen.
 *  Names are translated with the "wallpaper.<id>" message keys. */
export const WALLPAPERS: readonly { id: Exclude<Wallpaper, "custom">; photo: string | null; thumbnail: string | null; accent: string; credit?: Credit }[] = [
  {
    id: "rio",
    photo: "/wallpapers/rio.jpg",
    thumbnail: "/wallpapers/rio-mini.jpg",
    accent: "#e0662f",
    credit: {
      author: "Bruno Scramgnon",
      place: "Rio de Janeiro, Rio de Janeiro, Brasil",
      source: "Pexels",
      profile: "https://www.pexels.com/@brunoscramgnon/",
      donate: "https://www.paypal.com/donate?token=11_NnYV6W-ER8Zfl43zvAiPr5FqP1zkUG_U2jB7wlYwqIKRMWawPyoEV2CRH6JCte5n7miQPbrrM2EnY&locale.x=US",
    },
  },
  { id: "mountains", photo: "/wallpapers/mountains.jpg", thumbnail: "/wallpapers/mountains-mini.jpg", accent: "#d9822b" },
  { id: "alba", photo: null, thumbnail: null, accent: "#5b6ee1" },
];

/** Address of the current wallpaper image (null = the drawn wallpaper, the glass shapes). */
export function wallpaperPhoto(settings: Pick<Settings, "wallpaper" | "wallpaper_file"> | null | undefined): string | null {
  if (!settings) return "/wallpapers/rio.jpg";
  if (settings.wallpaper === "custom" && settings.wallpaper_file) return files.url(settings.wallpaper_file);
  const w = WALLPAPERS.find((x) => x.id === settings.wallpaper);
  return w ? w.photo : "/wallpapers/rio.jpg";
}

/** Credit for the current wallpaper photo (only for the photos that come with Alba). */
export function wallpaperCredit(settings: Pick<Settings, "wallpaper"> | null | undefined): Credit | null {
  return WALLPAPERS.find((x) => x.id === (settings?.wallpaper ?? "rio"))?.credit ?? null;
}
