import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CoverArt, coverHue, coverInitials } from "./cover";
import { GameTileFace } from "./tile";

describe("coverInitials", () => {
  it("uses one letter per word, or two letters of a single word", () => {
    expect(coverInitials("Amazon Luna")).toBe("AL");
    expect(coverInitials("Crunchyroll")).toBe("CR");
    expect(coverInitials("Hollow Knight: Silksong")).toBe("HK");
    expect(coverInitials("Z")).toBe("Z");
    expect(coverInitials("")).toBe("?");
  });
});

describe("coverHue", () => {
  // Existing LoadKit covers must keep their colour after the move.
  it("is stable per title and matches the algorithm LoadKit shipped", () => {
    const legacy = (name: string) => [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
    for (const n of ["Hades II", "Balatro", "Elden Ring", ""]) expect(coverHue(n)).toBe(legacy(n));
    expect(coverHue("Hades II")).not.toBe(coverHue("Balatro"));
  });
});

describe("CoverArt", () => {
  it("renders the generated cover alone when there is no image", () => {
    const html = renderToStaticMarkup(<CoverArt name="Deep Rock Galactic" />);
    expect(html).toContain("DR");
    expect(html).toContain(`hsl(${coverHue("Deep Rock Galactic")} 46% 21%)`);
    expect(html).not.toContain("<img");
  });

  it("layers a decorative image over it by default", () => {
    const html = renderToStaticMarkup(<CoverArt name="Elden Ring" src="https://cdn/er.jpg" />);
    expect(html).toContain('src="https://cdn/er.jpg"');
    expect(html).toContain('alt=""');
    expect(html).toContain('role="presentation"');
  });

  it("gives the image a real role when alt text is supplied", () => {
    const html = renderToStaticMarkup(<CoverArt name="Elden Ring" src="https://cdn/er.jpg" alt="Elden Ring cover" />);
    expect(html).toContain('alt="Elden Ring cover"');
    expect(html).not.toContain("presentation");
  });
});

describe("GameTileFace", () => {
  it("sets the title and subtitle over the art, with corner slots", () => {
    const html = renderToStaticMarkup(
      <GameTileFace title="Balatro" subtitle="Card game" art={<CoverArt name="Balatro" className="h-full w-full" />}
        topLeft={<span>Steam</span>} topRight={<span>fav</span>} />,
    );
    for (const part of ["Balatro", "Card game", "Steam", "fav", "aspect-[2/3]"]) expect(html).toContain(part);
  });

  it("has a wide shape for featured and card tiles", () => {
    expect(renderToStaticMarkup(<GameTileFace title="X" shape="wide" art={null} />)).toContain("aspect-video");
  });
});
