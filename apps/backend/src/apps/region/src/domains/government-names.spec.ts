import { governmentNamesOf } from './government-names';

const ASSEMBLY = {
  districtType: 'STATE_ASSEMBLY_DISTRICT',
  chamber: { en: 'House of Delegates', es: 'Cámara de Delegados' },
  member: { en: 'delegate', es: 'delegado' },
};

describe('governmentNamesOf (#1557)', () => {
  it("reads the region's chambers and boards, in each language", () => {
    expect(
      governmentNamesOf({
        legislature: { chambers: [ASSEMBLY] },
        countyBoard: {
          name: { en: 'Board of Commissioners' },
          member: { en: 'commissioner', es: 'comisionado' },
        },
      }),
    ).toEqual({
      chambers: [
        {
          districtType: 'STATE_ASSEMBLY_DISTRICT',
          chamber: { en: 'House of Delegates', es: 'Cámara de Delegados' },
          member: { en: 'delegate', es: 'delegado' },
        },
      ],
      countyBoard: {
        name: { en: 'Board of Commissioners', es: null },
        member: { en: 'commissioner', es: 'comisionado' },
      },
    });
  });

  it('names nothing for a region that declares nothing', () => {
    expect(governmentNamesOf(null)).toEqual({
      chambers: [],
      countyBoard: null,
    });
    expect(governmentNamesOf({ dataSources: [] })).toEqual({
      chambers: [],
      countyBoard: null,
    });
  });

  it('drops a name without English, or a chamber of an unknown type', () => {
    expect(
      governmentNamesOf({
        legislature: {
          chambers: [
            { ...ASSEMBLY, member: { es: 'delegado' } },
            { ...ASSEMBLY, districtType: 'CITY_COUNCIL_DISTRICT' },
          ],
        },
        countyBoard: { name: { en: 'Board' } },
      }),
    ).toEqual({ chambers: [], countyBoard: null });
  });

  it('keeps the first name a config gives a chamber', () => {
    const { chambers } = governmentNamesOf({
      legislature: {
        chambers: [ASSEMBLY, { ...ASSEMBLY, chamber: { en: 'Assembly' } }],
      },
    });
    expect(chambers.map((c) => c.chamber.en)).toEqual(['House of Delegates']);
  });
});
