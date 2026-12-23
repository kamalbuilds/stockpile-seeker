import Svg, { Line, Polyline } from 'react-native-svg'

import { usePaper } from '@/features/basket/ui/paper'

export function Sparkline({ points, width, height, color, markAt }: { points: [number, number][]; width: number; height: number; color: string; markAt?: number }) {
  const p = usePaper()
  if (points.length < 2) return null
  const xs = points.map((pt) => pt[0])
  const ys = points.map((pt) => pt[1])
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)]
  const [y0, y1] = [Math.min(...ys), Math.max(...ys)]
  const sx = (x: number) => ((x - x0) / (x1 - x0 || 1)) * width
  const sy = (y: number) => height - 2 - ((y - y0) / (y1 - y0 || 1)) * (height - 4)
  return (
    <Svg height={height} width={width}>
      {markAt && markAt >= x0 && markAt <= x1 ? (
        <Line stroke={p.mute} strokeDasharray="3,4" strokeWidth={1} x1={sx(markAt)} x2={sx(markAt)} y1={0} y2={height} />
      ) : null}
      <Polyline fill="none" points={points.map(([x, y]) => `${sx(x)},${sy(y)}`).join(' ')} stroke={color} strokeLinejoin="round" strokeWidth={2} />
    </Svg>
  )
}
