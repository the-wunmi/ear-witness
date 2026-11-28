import { useEffect } from 'react';
import { useConfig } from '../api/queries';
import { StationPanel } from '../components/StationPanel';
import { SubmitForm } from '../components/SubmitForm';

const CAN = [
  {
    k: 'Grid',
    can: 'Tell a 50 Hz grid from a 60 Hz one when hum is present. This is the most dependable result, and it can contradict a claimed location outright.',
    cannot: 'Name a city or country. One grid frequency covers whole continents.',
  },
  {
    k: 'Edits',
    can: 'Flag abrupt jumps, phase breaks and holes in the hum, the marks a splice tends to leave, with timestamps.',
    cannot: 'Prove a recording is unedited. A clean trace is absence of evidence.',
  },
  {
    k: 'Time',
    can: 'Rank candidate recording times by sliding the hum curve along public grid logs, with match scores.',
    cannot:
      'Time recordings from grids with no open archive, or ones newer than the latest published log.',
  },
];

export function HomePage() {
  const config = useConfig();
  useEffect(() => {
    document.title = 'Ear Witness · listen for the grid';
  }, []);

  return (
    <div className="page page--home">
      <section className="hero">
        <div className="hero__copy">
          <p className="hero__eyebrow">Electrical network frequency analysis</p>
          <h1 className="hero__title">
            Every recording made near mains power hears the grid.
            <span> Ear Witness listens for it.</span>
          </h1>
          <p className="hero__lede">
            Power grids hum at 50 or 60 Hz, and that frequency drifts by a few thousandths of a
            hertz from moment to moment, identically across the whole grid. Microphones pick it up.
            Paste a link or upload a recording, and Ear Witness extracts that hum to check which
            grid it came from, whether it was cut, and when it may have been made.
          </p>
        </div>
        <div className="hero__form">
          <SubmitForm config={config.data} />
        </div>
      </section>

      <section className="explainer" aria-labelledby="explainer-h">
        <h2 id="explainer-h" className="section-title">
          What the hum can and cannot show
        </h2>
        <div className="explainer__grid">
          {CAN.map((c, i) => (
            <article key={c.k} className="claim">
              <p className="claim__num">{String(i + 1).padStart(2, '0')}</p>
              <h3 className="claim__k">{c.k}</h3>
              <p className="claim__can">
                <span>Can</span>
                {c.can}
              </p>
              <p className="claim__cannot">
                <span>Cannot</span>
                {c.cannot}
              </p>
            </article>
          ))}
        </div>
        <p className="explainer__note">
          Many recordings carry no hum at all: phones outdoors on battery, calls through noise
          suppression, heavily compressed uploads. Ear Witness says <strong>No ENF detected</strong>{' '}
          and explains why, rather than guessing. A missing hum is not evidence of fakery.
        </p>
      </section>

      <StationPanel />
    </div>
  );
}
