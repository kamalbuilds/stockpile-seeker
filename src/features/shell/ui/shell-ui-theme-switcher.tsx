import { Pressable, View } from 'react-native'

import { Mono, usePaper } from '@/features/basket/ui/paper'
import { setTheme, useTheme } from '@/features/shell/data-access/use-theme'

export function ShellUiThemeSwitcher() {
  const { activeTheme, themes } = useTheme()
  const p = usePaper()

  return (
    <View style={{ flexDirection: 'row', gap: 8 }}>
      {themes.map((theme) => {
        const on = activeTheme === theme.name
        return (
          <Pressable
            accessibilityLabel={theme.label + ' theme'}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            key={theme.name}
            onPress={() => setTheme(theme.name)}
            style={{
              alignItems: 'center',
              backgroundColor: on ? p.ink : 'transparent',
              borderColor: p.ink,
              borderRadius: 12,
              borderWidth: 1.5,
              flex: 1,
              justifyContent: 'center',
              minHeight: 48,
            }}
          >
            <Mono style={{ color: on ? p.paper : p.ink, fontSize: 14, fontWeight: '700' }}>{theme.label}</Mono>
          </Pressable>
        )
      })}
    </View>
  )
}
