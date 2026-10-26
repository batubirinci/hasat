import { describe, expect, it } from "vitest";
import { assetKey, collectImages, isAvatar, isIcon, pickImages, type FoundImage } from "../src/core/images";

const parse = (h: string) => new DOMParser().parseFromString(h, "text/html");
const img = (url: string, o: Partial<FoundImage> = {}): FoundImage => ({ url, width: 0, height: 0, alt: "", source: "img", ...o });
const up = (id: number, size: string) => `https://cdn.dribbble.com/userupload/${id}/file/a${id}.png?format=webp&resize=${size}&vertical=center`;

describe("images options (min_width, largest_only, exclude)", () => {
  it("assetKey: an image URL without its size and format — the query params that set them, a WxH path segment, WordPress's -WxH suffix; other params stay", () => {
    expect(assetKey(up(7, "400x300"))).toBe(assetKey(up(7, "1200x900")));
    expect(assetKey(up(7, "400x300"))).not.toBe(assetKey(up(8, "400x300")));
    expect(assetKey("https://s.test/img/400x300/a.jpg")).toBe(assetKey("https://s.test/img/1200x900/a.jpg"));
    expect(assetKey("https://s.test/wp-content/uploads/a-300x200.jpg")).toBe(assetKey("https://s.test/wp-content/uploads/a.jpg"));
    const wiki = (px: number) => `https://upload.wikimedia.org/wikipedia/commons/thumb/a/a8/Tour_Eiffel.jpg/${px}px-Tour_Eiffel.jpg`;
    expect(assetKey(wiki(250))).toBe(assetKey(wiki(500))); // a Wikimedia thumb's NNNpx- prefix
    expect(assetKey("https://s.test/img?id=1&w=400")).toBe(assetKey("https://s.test/img?w=800&id=1"));
    expect(assetKey("https://s.test/img?id=1&w=400")).not.toBe(assetKey("https://s.test/img?id=2&w=400"));
  });

  it("assetKey strips a size or format param only when its value is one: another image behind q, s or format stays apart", () => {
    const tbn = (id: string) => `https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcR${id}&s=10`;
    expect(assetKey(tbn("AAA"))).not.toBe(assetKey(tbn("BBB")));
    expect(assetKey("https://s.test/chart.png?s=AAPL")).not.toBe(assetKey("https://s.test/chart.png?s=MSFT"));
    expect(assetKey("https://s.test/flag.png?format=de")).not.toBe(assetKey("https://s.test/flag.png?format=fr"));
    expect(assetKey("https://s.test/a.jpg?w=400&fm=webp&q=80&dpr=1.5")).toBe(assetKey("https://s.test/a.jpg?w=1600&fm=jpg&q=60&dpr=2"));
    expect(assetKey("https://s.test/a.jpg?width=300px&ar=16:9&fm=auto&crop=16,9")).toBe(assetKey("https://s.test/a.jpg"));
    const drib = (size: string) => `https://cdn.dribbble.com/userupload/48932656/file/b74a.png?crop=262x0-5498x3927&format=webp&resize=${size}&vertical=center`;
    expect(assetKey(drib("400x300"))).toBe(assetKey(drib("1200x900")));
  });

  it("the icon and avatar words count only on a small image or one of unknown width: a big picture named logo or icon, a listing photo under /users/ stay", () => {
    expect(isIcon(img("https://s.test/blog/new-logo-reveal.jpg", { width: 1600, height: 900 }))).toBe(false);
    expect(isIcon(img("https://s.test/icon-design-trends-2026.png", { width: 1200, height: 630 }))).toBe(false);
    expect(isIcon(img("https://s.test/cards/1.jpg", { width: 1200, height: 800, hint: "card brand-logos" }))).toBe(false);
    expect(isIcon(img("https://s.test/nike-logo-123.png", { width: 800, height: 800 }))).toBe(false);
    expect(isIcon(img("https://s.test/brand/logo.png", { width: 120, height: 40 }))).toBe(true);
    expect(isIcon(img("https://s.test/icons/x.png"))).toBe(true); // width not known
    expect(isAvatar(img("https://s.test/uploads/users/77/listing-photo.jpg", { width: 600, height: 600 }))).toBe(false); // user: small only
    expect(isAvatar(img("https://s.test/users/77/a.jpg", { width: 96, height: 96 }))).toBe(true);
    expect(isAvatar(img("https://s.test/avatars/77.jpg", { width: 400, height: 400 }))).toBe(true); // avatar / profile: small or square
  });

  it("Dribbble's search page: one row per shot (the widest), no avatars, no logos or icons, in document order; off by default", async () => {
    const doc = parse(`<body>
      <img src="https://cdn.dribbble.com/assets/logo-2x.png" class="site-logo" width="96" height="30" alt="Dribbble">
      <ol>
        <li><img src="${up(7, "400x300")}" srcset="${up(7, "400x300")} 400w, ${up(7, "1200x900")} 1200w" alt="Football Dashboard">
          <a class="avatar"><img src="https://cdn.dribbble.com/users/11/avatars/small/a.png?1600" width="24" height="24" alt="Ann"></a></li>
        <li><img src="${up(8, "400x300")}" data-srcset="${up(8, "400x300")} 400w, ${up(8, "1200x900")} 1200w" alt="Recipe website"></li>
      </ol>
      <img src="https://cdn.dribbble.com/assets/icons/heart.svg" alt=""></body>`);
    const found = await collectImages(doc, 0);
    expect(found.find((i) => i.url === up(7, "400x300"))).toMatchObject({ width: 0, declared: 400 }); // the srcset's w descriptor of the src
    expect(found.find((i) => i.url.includes("/avatars/"))).toMatchObject({ width: 24, hint: "avatar" });
    expect(pickImages(found)).toEqual(found); // no options: today's rows
    const shots = pickImages(found, { largestOnly: true, exclude: ["avatar", "icon"] });
    expect(shots.map((i) => [i.url, i.width, i.alt])).toEqual([
      [up(7, "1200x900"), 1200, "Football Dashboard"],
      [up(8, "1200x900"), 1200, "Recipe website"],
    ]);
    expect(pickImages(found, { minWidth: 800 }).map((i) => i.url)).toEqual([up(7, "1200x900"), up(8, "1200x900")]);
    expect(pickImages(found, { exclude: ["avatar"] }).some((i) => i.url.includes("/avatars/"))).toBe(false);
    expect(pickImages(found, { exclude: ["icon"] }).map((i) => i.url)).toEqual([up(7, "1200x900"), up(7, "400x300"), up(8, "1200x900"), up(8, "400x300")]);
  });

  it("largest_only keeps the widest variant in the first one's place, and an asset once per run (seen spans the pages)", () => {
    const page = [img("https://s.test/a.jpg?w=400", { width: 400, height: 300, alt: "A" }), img("https://s.test/b.jpg", { width: 50, height: 50 }), img("https://s.test/a.jpg?w=1600", { width: 1600, height: 1200 })];
    const seen = new Set<string>();
    expect(pickImages(page, { largestOnly: true }, seen).map((i) => [i.url, i.width, i.height, i.alt])).toEqual([
      ["https://s.test/a.jpg?w=1600", 1600, 1200, "A"],
      ["https://s.test/b.jpg", 50, 50, ""],
    ]);
    expect(pickImages([img("https://s.test/a.jpg?w=800", { width: 800 }), img("https://s.test/c.jpg")], { largestOnly: true }, seen).map((i) => i.url)).toEqual(["https://s.test/c.jpg"]);
    const plain = new Set<string>(); // without largest_only a run sees each URL once, as before
    expect(pickImages(page, {}, plain)).toHaveLength(3);
    expect(pickImages([img("https://s.test/a.jpg?w=400"), img("https://s.test/a.jpg?w=800")], {}, plain).map((i) => i.url)).toEqual(["https://s.test/a.jpg?w=800"]);
  });

  it("min_width: the loaded width, the width attribute or the srcset descriptor; an image whose width is not known is left out", () => {
    const page = [img("https://s.test/1.jpg", { width: 900 }), img("https://s.test/2.jpg", { declared: 1200 }), img("https://s.test/3.jpg", { width: 300, declared: 1200 }), img("https://s.test/4.jpg")];
    expect(pickImages(page, { minWidth: 800 }).map((i) => [i.url, i.width])).toEqual([
      ["https://s.test/1.jpg", 900],
      ["https://s.test/2.jpg", 1200],
    ]);
  });

  it("avatar: avatar / profile / user (a word) in the class, alt or path of a small or square image; icon: ≤ 64 px, a small svg / ico, icon / logo / sprite in the class or path", () => {
    expect(isAvatar(img("https://s.test/u/a.png", { width: 48, height: 48, hint: "user-avatar" }))).toBe(true);
    expect(isAvatar(img("https://s.test/profiles/9.jpg", { width: 400, height: 400 }))).toBe(true); // square
    expect(isAvatar(img("https://s.test/a.jpg", { width: 120, height: 80, alt: "User photo" }))).toBe(true); // small
    expect(isAvatar(img("https://cdn.dribbble.com/userupload/1/file/a.png", { width: 400, height: 400 }))).toBe(false); // userupload is not the word
    expect(isAvatar(img("https://s.test/users/1/cover.jpg", { width: 1600, height: 400 }))).toBe(false); // large and wide
    expect(isAvatar(img("https://s.test/users/1/a.jpg"))).toBe(false); // size not known: kept
    expect(isAvatar(img("https://s.test/a.jpg", { width: 40, height: 40 }))).toBe(false); // small, but nothing says avatar
    expect(isIcon(img("https://s.test/a.png", { width: 32, height: 32 }))).toBe(true);
    expect(isIcon(img("https://s.test/a.svg", { bytes: 900 }))).toBe(true);
    expect(isIcon(img("https://s.test/favicon.ico", { bytes: 1500 }))).toBe(true);
    expect(isIcon(img("https://s.test/map.svg", { bytes: 90_000 }))).toBe(false);
    expect(isIcon(img("https://s.test/a.svg"))).toBe(false); // bytes not known, nothing else says icon
    expect(isIcon(img("https://s.test/sprites/x.png", { width: 200, height: 40 }))).toBe(true);
    expect(isIcon(img("https://s.test/photo.jpg", { width: 600, height: 400, hint: "hero catalog" }))).toBe(false);
  });
});
