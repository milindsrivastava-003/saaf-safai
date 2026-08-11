import { View } from 'react-native';
import Svg, { Circle, Defs, Pattern, Rect, Line } from 'react-native-svg';
import { theme } from '../theme';

export interface DonutSegment {
  /** 0-1 fraction of the whole ring. */
  fraction: number;
  color: string;
  /** Renders as a diagonal-hatch pattern instead of a solid color — used
   * for "we can't see inside this" rather than a normal category. */
  hatched?: boolean;
}

interface Props {
  size: number;
  strokeWidth?: number;
  segments: DonutSegment[];
  children?: React.ReactNode;
}

const HATCH_ID = 'storageDonutHatch';

/** Multi-segment ring, e.g. used-space breakdown by category. Segments are
 * drawn in order starting from the top, clockwise; any remainder (fractions
 * not summing to 1) is left as the base track color. */
export function StorageDonut({ size, strokeWidth = 16, segments, children }: Props) {
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const center = size / 2;

  let cumulative = 0;

  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ position: 'absolute' }}>
        <Defs>
          <Pattern id={HATCH_ID} width={6} height={6} patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
            <Rect width={6} height={6} fill={theme.color.unknown} />
            <Line x1={0} y1={0} x2={0} y2={6} stroke={theme.color.mistDim} strokeWidth={2.5} />
          </Pattern>
        </Defs>

        <Circle cx={center} cy={center} r={radius} stroke={theme.color.ink2} strokeWidth={strokeWidth} fill="none" />

        {segments.map((seg, i) => {
          const dash = circumference * Math.max(0, Math.min(1, seg.fraction));
          const offset = -cumulative;
          cumulative += dash;
          return (
            <Circle
              key={i}
              cx={center}
              cy={center}
              r={radius}
              stroke={seg.hatched ? `url(#${HATCH_ID})` : seg.color}
              strokeWidth={strokeWidth}
              fill="none"
              strokeDasharray={`${dash}, ${circumference}`}
              strokeDashoffset={offset}
              transform={`rotate(-90 ${center} ${center})`}
            />
          );
        })}
      </Svg>
      {children}
    </View>
  );
}
