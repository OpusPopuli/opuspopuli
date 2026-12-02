import { countyMetadata, describeCounty } from "@/lib/server/county-metadata";

const ROWS = {
  countyThresholds: [
    {
      fips: "06097",
      name: "Sonoma County",
      population: 485_375,
      populationSource: "https://census.example/co-est2024.csv",
      signaturesRequired: 19_746,
    },
    {
      fips: "06003",
      name: "Alpine County",
      population: null,
      signaturesRequired: 62,
    },
  ],
};

const reading = (data: unknown) => jest.fn().mockResolvedValue(data);
const CARD =
  "https://shapes.example/storage/v1/object/public/shapes/0123456789abcdef/card-06097.png";
const noCard = () => Promise.resolve(null);

describe("countyMetadata (#1477)", () => {
  it("titles and describes a county from its public figures", async () => {
    const query = reading(ROWS);
    const meta = await countyMetadata("06097", query, noCard);
    expect(meta.title).toBe("Sonoma County");
    expect(meta.description).toBe(
      "19,746 signatures put a measure on the Sonoma County ballot. A county of 485,375 people.",
    );
    expect(meta.alternates?.canonical).toBe("/region/county/06097");
    expect(meta.robots).toBeUndefined();
  });

  it("leaves out a population the record doesn't have", () => {
    expect(describeCounty(ROWS.countyThresholds[1])).not.toMatch(/people/);
  });

  it("leaves out a population without its own source (plan §3)", () => {
    expect(
      describeCounty({ ...ROWS.countyThresholds[0], populationSource: null }),
    ).not.toMatch(/people/);
  });

  it("keeps a malformed code out of the index without a read", async () => {
    const query = reading(ROWS);
    const card = jest.fn(noCard);
    const meta = await countyMetadata("sup-1", query, card);
    expect(card).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
    expect(meta.robots).toEqual({ index: false, follow: true });
  });

  it("keeps a code no county has out of the index", async () => {
    const meta = await countyMetadata("99999", reading(ROWS), noCard);
    expect(meta.robots).toEqual({ index: false, follow: true });
  });

  it("stays indexable on a failed read, which is transient", async () => {
    const meta = await countyMetadata("06097", reading(null), noCard);
    expect(meta.title).toBe("County");
    expect(meta.robots).toBeUndefined();
  });

  it("shows the county's share card in a link preview (#1113)", async () => {
    const card = jest.fn().mockResolvedValue(CARD);
    const meta = await countyMetadata("06097", reading(ROWS), card);
    expect(card).toHaveBeenCalledWith("06097");
    expect(meta.openGraph?.images).toEqual([
      {
        url: CARD,
        width: 1200,
        height: 630,
        alt: "19,746 signatures put a measure on the Sonoma County ballot. A county of 485,375 people.",
      },
    ]);
    expect(meta.twitter).toMatchObject({
      card: "summary_large_image",
      images: [CARD],
    });
  });

  it("keeps the site's own image when no card is published", async () => {
    // A page's openGraph and twitter replace the layout's: without this the
    // preview would have no image at all.
    const meta = await countyMetadata("06097", reading(ROWS), noCard);
    expect(meta.openGraph?.images).toEqual([
      expect.objectContaining({ url: "/social/og-image.png" }),
    ]);
    expect(meta.twitter).toMatchObject({
      card: "summary_large_image",
      images: ["/social/og-image.png"],
    });
  });
});
