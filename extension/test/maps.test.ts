import { describe, expect, it } from "vitest";
import { coordinates, mapsFeed, mapsPlace } from "../src/core/maps";

const parse = (h: string) => new DOMParser().parseFromString(h, "text/html");

describe("Google Maps", () => {
  it("coordinates: the place pin first, else the map centre", () => {
    expect(coordinates("https://www.google.com/maps/place/Cafe/@52.5,13.4,17z/data=!3d52.5200066!4d13.404954")).toEqual({ lat: "52.5200066", lng: "13.404954" });
    expect(coordinates("https://www.google.com/maps/search/cafe/@-33.86,151.2,14z")).toEqual({ lat: "-33.86", lng: "151.2" });
    expect(coordinates("https://www.google.com/maps")).toEqual({ lat: "", lng: "" });
  });

  it("the feed: place links (once each), scrolled; end when Maps says so", () => {
    document.body.innerHTML = `<div role="feed"><a href="/maps/place/A/data=!3d1!4d2">A</a><a href="/maps/place/A/data=!3d1!4d2">A</a><a href="/maps/place/B">B</a></div>`;
    expect(mapsFeed(document)).toEqual({ links: ["https://shop.test/maps/place/A/data=!3d1!4d2", "https://shop.test/maps/place/B"], end: false });
    document.querySelector('[role="feed"]')!.insertAdjacentHTML("beforeend", `<span class="HlvSq">You've reached the end of the list.</span>`);
    expect(mapsFeed(document).end).toBe(true);
  });

  it("a place page", () => {
    const doc = parse(`<body><h1 class="DUwDvf">Café Blau</h1>
      <div class="F7nice"><span><span aria-hidden="true">4.6</span></span><span><span>(1,234)</span></span></div>
      <button class="DkEaL">Coffee shop</button>
      <button data-item-id="address" aria-label="Address: Torstraße 1, 10119 Berlin">Torstraße 1</button>
      <a data-item-id="authority" href="https://blau.test/">blau.test</a>
      <button data-item-id="phone:tel:+493012345">030 12345</button>
      <div class="t39EBf" aria-label="Monday, 8 AM to 6 PM; Tuesday, 8 AM to 6 PM"></div>
      <button jsaction="pane.heroHeaderImage.click"><img src="https://lh5.googleusercontent.com/p/abc=w400"></button></body>`);
    expect(mapsPlace(doc, "https://www.google.com/maps/place/Cafe+Blau/data=!3d52.53!4d13.4")).toEqual({
      name: "Café Blau",
      rating: "4.6",
      review_count: "1234",
      category: "Coffee shop",
      address: "Torstraße 1, 10119 Berlin",
      latitude: "52.53",
      longitude: "13.4",
      phone: "+493012345",
      website: "https://blau.test/",
      hours: "Monday, 8 AM to 6 PM; Tuesday, 8 AM to 6 PM",
      images: "https://lh5.googleusercontent.com/p/abc=w400",
      place_url: "https://www.google.com/maps/place/Cafe+Blau/data=!3d52.53!4d13.4",
    });
  });
});
