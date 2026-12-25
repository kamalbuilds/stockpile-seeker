import { ActivityIndicator, Pressable, View } from 'react-native'

import { Mono, usePaper } from '@/features/basket/ui/paper'
import { sentences } from '@/features/shell/util/sentences'

interface ButtonProps {
  label: string
  onPress: () => void
  disabled?: boolean
  busy?: boolean
  hint?: string
}

// The one primary action on a screen: ink on paper, inverted in dark mode.
export function InkButton({ label, onPress, disabled, busy, hint }: ButtonProps) {
  const p = usePaper()
  const off = disabled || busy
  const dim = disabled && !busy
  return (
    <Pressable
      accessibilityHint={hint}
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ busy: !!busy, disabled: !!off }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => ({
        alignItems: 'center',
        backgroundColor: dim ? 'transparent' : p.ink,
        borderColor: p.mute,
        borderRadius: 12,
        borderStyle: 'dashed',
        borderWidth: dim ? 1.5 : 0,
        flexDirection: 'row',
        gap: 10,
        justifyContent: 'center',
        minHeight: 56,
        opacity: pressed ? 0.8 : 1,
        paddingHorizontal: 18,
        paddingVertical: 12,
      })}
    >
      {busy ? <ActivityIndicator color={p.paper} /> : null}
      <Mono style={{ color: dim ? p.mute : p.paper, flexShrink: 1, fontSize: 16, fontWeight: '800', letterSpacing: 0.6, textAlign: 'center' }}>{label}</Mono>
    </Pressable>
  )
}

export function LineButton({ label, onPress, disabled, hint, danger }: ButtonProps & { danger?: boolean }) {
  const p = usePaper()
  const color = danger ? p.bad : p.ink
  return (
    <Pressable
      accessibilityHint={hint}
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        alignItems: 'center',
        borderColor: disabled ? p.mute : color,
        borderRadius: 12,
        borderStyle: disabled ? 'dashed' : 'solid',
        borderWidth: 1.5,
        justifyContent: 'center',
        minHeight: 48,
        opacity: pressed ? 0.7 : 1,
        paddingHorizontal: 16,
        paddingVertical: 10,
      })}
    >
      <Mono style={{ color: disabled ? p.mute : color, fontSize: 14, fontWeight: '700', textAlign: 'center' }}>{label}</Mono>
    </Pressable>
  )
}

export function Chip({ label, on, onPress, disabled }: { label: string; on: boolean; onPress: () => void; disabled?: boolean }) {
  const p = usePaper()
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled, selected: on }}
      disabled={disabled}
      onPress={onPress}
      style={{ backgroundColor: on ? p.ink : 'transparent', borderColor: disabled ? p.mute : p.ink, borderRadius: 999, borderStyle: disabled ? 'dashed' : 'solid', borderWidth: 1.5, minHeight: 44, justifyContent: 'center', paddingHorizontal: 14 }}
    >
      <Mono style={{ color: disabled ? p.mute : on ? p.paper : p.ink, fontSize: 14, fontWeight: '700' }}>{label}</Mono>
    </Pressable>
  )
}

// A line of text that opens something: a real tap target, never a bare link.
export function TextAction({ label, onPress, danger }: { label: string; onPress: () => void; danger?: boolean }) {
  const p = usePaper()
  return (
    <Pressable accessibilityLabel={label} accessibilityRole="button" onPress={onPress} style={{ justifyContent: 'center', minHeight: 44 }}>
      <Mono style={{ color: danger ? p.bad : p.ink, fontSize: 14, fontWeight: '700', textDecorationLine: 'underline' }}>{label}</Mono>
    </Pressable>
  )
}

// A tinted box for offline, closed-market, low-balance and partial-failure messages. Text carries the meaning, colour only backs it.
export function Notice({ tone, title, children }: { tone: 'warn' | 'bad' | 'good' | 'ink'; title: string; children?: string }) {
  const p = usePaper()
  const c = p.tone(tone)
  return (
    <View accessible accessibilityLabel={sentences([title, children])} accessibilityRole="alert" style={{ borderColor: c, borderLeftWidth: 4, borderRadius: 4, borderWidth: 1, gap: 2, padding: 12 }}>
      <Mono style={{ color: c, fontSize: 14, fontWeight: '800' }}>{title}</Mono>
      {children ? <Mono style={{ color: p.ink, fontSize: 13, lineHeight: 19 }}>{children}</Mono> : null}
    </View>
  )
}
