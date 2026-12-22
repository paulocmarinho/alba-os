import common from "./common";
import errors from "./errors";
import shell from "./shell";

const areas = [common, errors, shell];

/** All messages of every area, merged per language. */
export const catalogue = {
  "pt-BR": Object.assign({}, ...areas.map((a) => a["pt-BR"])) as (typeof areas)[number]["pt-BR"] &
    (typeof common)["pt-BR"] & (typeof errors)["pt-BR"] & (typeof shell)["pt-BR"],
  en: Object.assign({}, ...areas.map((a) => a.en)) as Record<string, string>,
};
