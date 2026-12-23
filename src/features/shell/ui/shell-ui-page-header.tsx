import Ionicons from '@expo/vector-icons/Ionicons'
import type { ComponentProps, ReactNode } from 'react'
import { Text, View } from 'react-native'

import { MONO, Mono, Serif, usePaper } from '@/features/basket/ui/paper'

export function ShellUiPageHeader({
  description = null,
  icon = null,
  title,
}: {
  description?: ReactNode | string
  icon?: ReactNode
  title: string
}) {
  const p = usePaper()
  return (
    <View style={{ gap: 8 }}>
      <View style={{ alignItems: 'center', flexDirection: 'row', gap: 12 }}>
        {icon}
        <Serif accessibilityRole="header" style={{ flex: 1, fontSize: 28, fontWeight: '700' }}>
          {title}
        </Serif>
      </View>
      {typeof description === 'string' ? (
        <Mono style={{ color: p.mute, fontSize: 14, lineHeight: 21 }}>{description}</Mono>
      ) : (
        description
      )}
    </View>
  )
}

export function ShellUiHeaderTitle({
  foregroundColor,
  icon,
  tintColor,
  title,
}: {
  foregroundColor: string
  icon: ComponentProps<typeof Ionicons>['name']
  tintColor: string
  title: string
}) {
  return (
    <View style={{ alignItems: 'center', flexDirection: 'row', gap: 8 }}>
      <Ionicons color={tintColor} name={icon} size={20} />
      <Text style={{ color: foregroundColor, fontFamily: MONO, fontSize: 18, fontWeight: '800', letterSpacing: 0.4 }}>{title}</Text>
    </View>
  )
}
