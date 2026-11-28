import type { Artifact } from '@ear-witness/contracts';
import { useState } from 'react';

export function ArtifactFigure({
  artifact,
  caption,
  alt,
}: {
  artifact: Artifact;
  caption: string;
  alt: string;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <figure className="plate">
      {failed ? (
        <p className="plate__missing">This image could not be loaded.</p>
      ) : (
        <a href={artifact.url} target="_blank" rel="noreferrer" className="plate__link">
          <img
            src={artifact.url}
            alt={alt}
            loading="lazy"
            decoding="async"
            onError={() => setFailed(true)}
          />
        </a>
      )}
      <figcaption>
        {caption}
        <span className="muted"> · PNG, opens full size</span>
      </figcaption>
    </figure>
  );
}
