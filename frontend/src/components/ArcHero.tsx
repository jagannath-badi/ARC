import React from 'react';
import { ArcComposer, type ArcComposerProps } from './ArcComposer';

export interface ArcHeroProps {
  composerProps: ArcComposerProps;
}

export const ArcHero: React.FC<ArcHeroProps> = ({
  composerProps,
}) => {
  return (
    <>
      <section className="hero" id="hero">
        <h1>
          What are we <span className="g">engineering</span> today?
        </h1>
        <p>Explore concepts, analyse circuits and solve engineering problems.</p>
      </section>
      <div className="cwrap" id="cw">
        <ArcComposer {...composerProps} />
      </div>
    </>
  );
};
