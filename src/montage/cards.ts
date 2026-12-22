import { cleanText, fit, h, treeToPng, type Brand } from "../carousel/render.js";

export const MONTAGE_WIDTH = 1080;
export const MONTAGE_HEIGHT = 1920;

export type CardStyle = "title" | "lower";

export const TITLE_CARD = { height: 620, y: 650 } as const;
export const LOWER_CARD = { height: 300, y: 1330 } as const;
export const BADGE = { width: 380, height: 76, x: 40, y: 230 } as const;

/** Index of the word that gets the accent colour: the last one, which is where the punchline usually is. */
export function accentWord(words: string[]): number {
  return words.length > 1 ? words.length - 1 : -1;
}

/** Big, heavy, upper-case words across the middle of the picture, like the title cards in a launch film. */
export async function renderTitleCard(text: string, brand: Brand): Promise<Uint8Array> {
  const clean = cleanText(text).toUpperCase();
  const words = clean.split(" ").filter(Boolean);
  const size = fit(clean, [[8, 230], [14, 190], [22, 150], [34, 116]]);
  const accent = accentWord(words);
  const tree = h("div", { width: MONTAGE_WIDTH, height: TITLE_CARD.height, alignItems: "center", justifyContent: "center", padding: "0 48px", fontFamily: "Inter" }, [
    h(
      "div",
      { flexWrap: "wrap", justifyContent: "center", alignItems: "center", textAlign: "center" },
      words.map((w, i) => h("div", { fontSize: size, fontWeight: 800, color: i === accent ? brand.accent : "#FFFFFF", margin: "0 16px", lineHeight: 1.02, letterSpacing: -5, textShadow: "0 8px 30px rgba(0,0,0,0.85), 0 0 8px rgba(0,0,0,0.8)" }, w)),
    ),
  ]);
  return treeToPng(tree, MONTAGE_WIDTH, TITLE_CARD.height);
}

/** A smaller line low in the picture, with an accent edge. */
export async function renderLowerCard(text: string, brand: Brand): Promise<Uint8Array> {
  const clean = cleanText(text).toUpperCase();
  const tree = h("div", { width: MONTAGE_WIDTH, height: LOWER_CARD.height, alignItems: "center", justifyContent: "flex-start", padding: "0 56px", fontFamily: "Inter" }, [
    h("div", { background: "rgba(8,11,16,0.62)", borderLeft: `14px solid ${brand.accent}`, borderRadius: 20, padding: "26px 40px", maxWidth: 960 }, [
      h("div", { fontSize: fit(clean, [[18, 84], [32, 66], [54, 52]]), fontWeight: 800, color: "#FFFFFF", lineHeight: 1.08, letterSpacing: -2 }, clean),
    ]),
  ]);
  return treeToPng(tree, MONTAGE_WIDTH, LOWER_CARD.height);
}

/** The small label that says the picture is generated. */
export async function renderBadge(text: string): Promise<Uint8Array> {
  const clean = cleanText(text);
  const tree = h("div", { width: BADGE.width, height: BADGE.height, alignItems: "center", justifyContent: "center", background: "rgba(8,11,16,0.62)", borderRadius: 38, fontFamily: "Inter" }, [
    h("div", { fontSize: fit(clean, [[16, 32], [26, 26]]), fontWeight: 700, color: "#FFFFFF", letterSpacing: 1 }, clean),
  ]);
  return treeToPng(tree, BADGE.width, BADGE.height);
}
