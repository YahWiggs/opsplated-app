import { describe, expect, it } from "vitest";
import { matchBottledDrink } from "../inventory/bottledDrinks";
import { matchStandardVendor } from "../vendors";

describe("matchBottledDrink", () => {
  const cases: [string, string | null][] = [
    ["Lotz2-Beverages-Bottle-Water", "Bottled water"],
    ["Bottle-Water", "Bottled water"],
    ["Bottle-Dasani Water", "Bottled water"],
    ["Lotz2-Beverage-Bottle-Smart Water", "Smart Water"],
    ["Lotz2-Beverage-Bottle-Vitamin Water", "Vitamin Water"],
    ["Lotz2-Beverage-Bottle-Powerade", "Powerade (bottle)"],
    ["Bottle-Powerade", "Powerade (bottle)"],
    ["Lotz2-Beverage-Bottle-Mexican Coke", "Mexican Coke"],
    ["Beverage-Bottle-Mexican Sprite", "Mexican Sprite"],
    ["Lotz2-Beverage-Bottle-Fanta Orange 12 oz", "Fanta (bottle)"],
    ["Beverage-Monster Energy", "Monster Energy"],
    // Poured, not bottled, or not on the list.
    ["Lotz2-Fountain Soda-Powerade", null],
    ["Mod-Fountain Soda-Vitamin Water", null],
    ["Lotz2-Fountain Soda-Mango Fanta", null],
    ["Lotz2-Beverages-Bottle-Soda", null],
    ["Lotz2-Beverage-Bottle-Coke", null],
    ["Lotz2-Beverage-Bottle-Milk", null],
    ["Lotz2-Beverage-Bottle-Gatorade", null],
    ["Lotz2-Beverage-Kids Juice", null],
  ];
  it.each(cases)("%s → %s", (name, drink) => {
    expect(matchBottledDrink(name)?.name ?? null).toBe(drink);
  });
});

describe("matchStandardVendor", () => {
  const cases: [string, string | null][] = [
    ["BJ'S WHOLESALE CLUB #0123", "BJ's Wholesale Club"],
    ["BJs", "BJ's Wholesale Club"],
    ["SAM'S CLUB #6372", "Sam's Club"],
    ["Sams Club", "Sam's Club"],
    ["samsclub.com", "Sam's Club"],
    ["RESTAURANT DEPOT - ATLANTA", "Restaurant Depot"],
    ["JETRO / RESTAURANT DEPOT", "Restaurant Depot"],
    ["FoodServiceDirect.com", "FoodServiceDirect"],
    ["Food Service Direct Inc", "FoodServiceDirect"],
    ["BJS 0123", "BJ's Wholesale Club"],
    ["BJ's Restaurant & Brewhouse", null],
    ["Performance Foodservice Atlanta", null],
    ["C.H. Robinson", null],
    ["Sam's Seafood", null],
  ];
  it.each(cases)("%s → %s", (name, vendor) => {
    expect(matchStandardVendor(name)?.name ?? null).toBe(vendor);
  });
});
