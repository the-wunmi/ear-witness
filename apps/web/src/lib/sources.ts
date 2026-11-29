/** Who publishes each grid record Ear Witness can hold, as checked against the live services. */
export const GRID_PUBLISHERS: Record<
  string,
  { publisher: string; resolution: string; lag: string; licence: string; url: string }
> = {
  gb_neso: {
    publisher: 'National Energy System Operator (NESO)',
    resolution: '1 s',
    lag: '1 to 6 weeks after the month ends',
    licence: 'NESO Open Data Licence',
    url: 'https://www.neso.energy/data-portal/system-frequency-data',
  },
  fingrid: {
    publisher: 'Fingrid Oyj',
    resolution: '0.1 s, averaged to 1 s',
    lag: '2 to 7 weeks after the month ends',
    licence: 'CC BY 4.0',
    url: 'https://data.fingrid.fi/en/datasets/339',
  },
};
