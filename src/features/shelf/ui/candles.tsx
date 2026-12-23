import Svg, { G, Line, Rect } from 'react-native-svg'

import { usePaper } from '@/features/basket/ui/paper'

export type Candle = [number, number, number, number, number, number]

export function Candles({ candles, width, height }: { candles: Candle[]; width: number; height: number }) {
  const p = usePaper()
  if (candles.length < 2) return null
  const lo = Math.min(...candles.map((c) => c[3]))
  const hi = Math.max(...candles.map((c) => c[2]))
  const sy = (y: number) => 2 + (1 - (y - lo) / (hi - lo || 1)) * (height - 4)
  const step = width / candles.length
  const body = Math.max(2, step * 0.62)
  return (
    <Svg height={height} width={width}>
      {candles.map(([t, o, h, l, c], i) => {
        const x = i * step + step / 2
        const color = c >= o ? p.good : p.bad
        return (
          <G key={t}>
            <Line stroke={color} strokeWidth={1} x1={x} x2={x} y1={sy(h)} y2={sy(l)} />
            <Rect
              fill={color}
              height={Math.max(1, Math.abs(sy(o) - sy(c)))}
              width={body}
              x={x - body / 2}
              y={Math.min(sy(o), sy(c))}
            />
          </G>
        )
      })}
    </Svg>
  )
}
