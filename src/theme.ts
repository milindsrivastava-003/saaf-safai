/**
 * Single committed dark identity (instrument-panel / sonar HUD), matching
 * the approved redesign wireframe. Not theme-switched by design — a real
 * scanning/detection UI reads as dark-ground by convention.
 */
export const theme = {
  color: {
    void: '#0A0E14',
    ink: '#131A24',
    ink2: '#1A2330',
    signal: '#4DF0C8',
    reclaim: '#FFB25E',
    danger: '#FF5C72',
    text: '#E8ECF1',
    mist: '#7A8699',
    mistDim: '#4A5568',
    hairline: 'rgba(122, 134, 153, 0.16)',
    /** "We can't see inside this" — rendered as a hatch pattern, not a
     * solid fill, on the Storage donut. Distinct from ink2 so it doesn't
     * read as just another surface color. */
    unknown: '#2A3340',
  },
  font: {
    mono: 'monospace',
  },
  radius: {
    sm: 10,
    md: 14,
    lg: 22,
    pill: 999,
  },
} as const;
