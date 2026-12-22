import apps from "./apps";
import common from "./common";
import errors from "./errors";
import settings from "./settings";
import shell from "./shell";

/** Every message area. Add new area modules here. */
const AREAS = [common, errors, shell, apps, settings] as const;

type Area = (typeof AREAS)[number];
type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never;
type Messages = UnionToIntersection<Area["pt-BR"]>;

function merge(language: "pt-BR" | "en") {
  const merged: Record<string, string> = {};
  for (const area of AREAS) {
    for (const [key, text] of Object.entries(area[language])) {
      if (key in merged) console.warn(`i18n: duplicate message key ${key}`);
      merged[key] = text;
    }
  }
  return merged as Messages;
}

/** All messages of every area, merged per language. */
export const catalogue = { "pt-BR": merge("pt-BR"), en: merge("en") };
