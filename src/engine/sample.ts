import { DAY } from "./values";

/** What the generator plants, so that tests can check the workbench finds exactly this and nothing else. */
export const PLANTED = {
  spikeDay: "2025-11-28",
  outageDay: "2025-06-12",
  slowerFrom: "2025-08-18",
  duplicates: 125,
  unreadableAmounts: 14,
  mistypedAmount: 6490,
  misshapenRows: 3,
};

const PRODUCTS: [name: string, category: string, price: number, weight: number][] = [
  ["Desk lamp, brass", "Lighting", 64.9, 9],
  ["Clip-on reading light", "Lighting", 27.5, 8],
  ["Wool throw, undyed", "Textiles", 72, 9],
  ["Linen tea towels, set of 3", "Textiles", 31, 11],
  ["Enamel coffee pot", "Kitchen", 48.5, 12],
  ['Cast-iron pan, 10"', "Kitchen", 56, 13],
  ["Oak serving board", "Kitchen", 39.9, 10],
  ["Portable speaker", "Audio", 89, 8],
  ["Over-ear headphones", "Audio", 95.5, 6],
  ['Monitor stand, 24"', "Office", 58, 8],
  ["Cable organiser", "Office", 24, 6],
];
const AUDIO = PRODUCTS.filter(([, category]) => category === "Audio");
const CHANNELS: [string, number][] = [["Web", 52], ["App", 27], ["Store", 15], ["Phone", 6]];
const REGIONS: [string, number][] = [["North", 24], ["South", 31], ["East", 18], ["West", 27]];
/** Sunday first. */
const WEEKDAY = [1.16, 0.92, 0.9, 0.93, 0.97, 1.04, 1.18];

/** mulberry32: a small seeded generator, so that every visitor gets the same file. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const quote = (text: string) => (/[",]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

/** One year of orders for a shop that does not exist, as CSV text, one chunk per day. */
export function* sampleCsv(): Generator<string> {
  const rand = random(20250101);
  const pick = <T extends readonly unknown[]>(items: T[], weight: (item: T) => number): T => {
    let at = rand() * items.reduce((sum, item) => sum + weight(item), 0);
    return items.find((item) => (at -= weight(item)) < 0) ?? items[0];
  };
  const spike = Date.parse(PLANTED.spikeDay);
  const outage = Date.parse(PLANTED.outageDay);
  const slower = Date.parse(PLANTED.slowerFrom);
  const start = Date.UTC(2025, 0, 1);
  const undelivered = Date.UTC(2025, 11, 24); // orders still on their way when the file was made
  let id = 100_000;

  yield "order_id,ordered_at,channel,region,product,category,quantity,unit_price,amount,delivery_days,gift_wrap,currency\r\n";
  for (let day = start; day < Date.UTC(2026, 0, 1); day += DAY) {
    const usual = 135 * WEEKDAY[new Date(day).getUTCDay()] * (0.94 + rand() * 0.12);
    const orders = Math.round(day === outage ? usual * 0.12 : usual);
    const extra = day === spike ? 290 : 0;
    const minutes = Array.from({ length: orders + extra }, () => Math.floor(rand() ** 0.8 * 1440)).sort((a, b) => a - b);
    const date = new Date(day).toISOString().slice(0, 10);

    let text = "";
    for (const [i, minute] of minutes.entries()) {
      id++;
      // The extra orders on the spike day are spread through it and are all for audio products.
      const isExtra = extra > 0 && (i * extra) % minutes.length < extra;
      const [name, category, price] = isExtra ? pick(AUDIO, (p) => p[3]) : pick(PRODUCTS, (p) => p[3]);
      const [channel] = pick(CHANNELS, (c) => c[1]);
      const region = rand() < (channel === "Phone" ? 0.62 : 0.001) ? "" : pick(REGIONS, (r) => r[1])[0];
      const most = price < 40 ? 3 : price < 60 ? 2 : 1;
      const quantity = 1 + Math.floor(rand() ** 2 * most);
      const wait = 1 + Math.floor((rand() + rand()) * (day >= slower ? 4.4 : 3.1));
      const delivery = day >= undelivered ? "" : String(wait);
      const time = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

      let amount = (quantity * price).toFixed(2);
      let product = quote(name);
      if (id % 3600 === 7) amount = "TBC";
      if (id === 125_050) [amount, product] = [PLANTED.mistypedAmount.toFixed(2), quote(PRODUCTS[0][0])];
      const cells = [`SO-${id}`, `${date} ${time}`, channel, region, product, category, quantity, price.toFixed(2), amount, delivery, rand() < 0.11 ? "yes" : "no", "USD"];
      if (id === 112_345) cells.push("reprinted"); // one cell too many
      if (id === 131_313 || id === 140_404) cells.length = 9; // cut short

      const line = cells.join(",") + "\r\n";
      text += line;
      if (id % 400 === 0) text += line; // exported twice
    }
    yield text;
  }
}
