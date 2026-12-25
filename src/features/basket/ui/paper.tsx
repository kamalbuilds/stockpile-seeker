import { useState, type ReactNode } from 'react'
import { Platform, Text, View, type LayoutChangeEvent, type TextProps } from 'react-native'
import Svg, { Path } from 'react-native-svg'

import { useTheme } from '@/features/shell/data-access/use-theme'

export const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' })
export const SERIF = Platform.select({ ios: 'Georgia', default: 'serif' })

export type Tone = 'ink' | 'good' | 'warn' | 'bad'

export function usePaper() {
  const { isLight } = useTheme()
  const c = {
    paper: isLight ? '#F6F1E6' : '#1B1915',
    ink: isLight ? '#1C1A16' : '#F1ECE0',
    mute: isLight ? '#6F6859' : '#A39B8A',
    rule: isLight ? '#CFC6B1' : '#3A362D',
    good: isLight ? '#1E7A46' : '#4CC27F',
    warn: isLight ? '#9A6700' : '#E3A733',
    bad: isLight ? '#B3261E' : '#F2776F',
  }
  return { ...c, tone: (t: Tone) => (t === 'ink' ? c.ink : c[t]) }
}

export function Mono({ style, ...props }: TextProps) {
  const p = usePaper()
  return <Text {...props} style={[{ color: p.ink, fontFamily: MONO, fontVariant: ['tabular-nums'] }, style]} />
}

export function Serif({ style, ...props }: TextProps) {
  const p = usePaper()
  return <Text {...props} style={[{ color: p.ink, fontFamily: SERIF }, style]} />
}

export function Label({ children }: { children: ReactNode }) {
  const p = usePaper()
  return (
    <Text
      accessibilityRole="header"
      style={{ color: p.mute, fontFamily: MONO, fontSize: 12, letterSpacing: 1.6, textTransform: 'uppercase' }}
    >
      {children}
    </Text>
  )
}

// A strip of paper with a torn bottom edge, like a till receipt.
export function Receipt({ children, torn = true }: { children: ReactNode; torn?: boolean }) {
  const p = usePaper()
  const [w, setW] = useState(0)
  const tooth = 10
  let d = 'M0 0'
  for (let x = 0; x < w; x += tooth) d += ` L${x + tooth / 2} ${tooth / 2} L${Math.min(x + tooth, w)} 0`
  return (
    <View onLayout={(e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width)}>
      <View style={{ backgroundColor: p.paper, gap: 14, paddingHorizontal: 18, paddingTop: 20, paddingBottom: 16 }}>
        {children}
      </View>
      {torn && w > 0 ? (
        <Svg accessibilityElementsHidden height={tooth / 2} importantForAccessibility="no" width={w}>
          <Path d={d + ` L${w} 0 Z`} fill={p.paper} />
        </Svg>
      ) : null}
    </View>
  )
}

export function Rule({ dashed = true }: { dashed?: boolean }) {
  const p = usePaper()
  return <View style={{ borderBottomColor: p.rule, borderBottomWidth: 1, borderStyle: dashed ? 'dashed' : 'solid' }} />
}

// "COSTCO ........ $42.00". The label wraps under large text, the leader gives way first.
export function Leader({
  label,
  sub,
  value,
  tone = 'ink',
  strong,
}: {
  label: string
  sub?: string
  value: string
  tone?: Tone
  strong?: boolean
}) {
  const p = usePaper()
  return (
    <View accessible accessibilityLabel={`${label}, ${value}${sub ? ', ' + sub : ''}`} style={{ gap: 2 }}>
      <View style={{ alignItems: 'flex-end', flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        <Mono style={{ flexShrink: 1, fontSize: 15, fontWeight: strong ? '700' : '400' }}>{label}</Mono>
        <View style={{ borderBottomColor: p.rule, borderBottomWidth: 2, borderStyle: 'dotted', flex: 1, marginBottom: 5, minWidth: 8 }} />
        <Mono style={{ color: p.tone(tone), fontSize: 15, fontWeight: strong ? '700' : '400' }}>{value}</Mono>
      </View>
      {sub ? <Mono style={{ color: p.mute, fontSize: 12, lineHeight: 17 }}>{sub}</Mono> : null}
    </View>
  )
}

export function Stamp({ text, tone = 'good' }: { text: string; tone?: Tone }) {
  const p = usePaper()
  const c = p.tone(tone)
  return (
    <View
      accessibilityLabel={text}
      style={{ alignSelf: 'flex-start', borderColor: c, borderRadius: 4, borderWidth: 2, paddingHorizontal: 6, paddingVertical: 1, transform: [{ rotate: '-4deg' }] }}
    >
      <Mono style={{ color: c, fontSize: 12, fontWeight: '800', letterSpacing: 1.4 }}>{text}</Mono>
    </View>
  )
}
