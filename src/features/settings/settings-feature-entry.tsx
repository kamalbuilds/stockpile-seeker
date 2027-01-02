import Constants from 'expo-constants'

import { Label, Mono, Receipt, usePaper } from '@/features/basket/ui/paper'
import { Preferences } from '@/features/basket/ui/preferences'
import { ReminderCard } from '@/features/basket/ui/reminder-card'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'
import { ShellUiThemeSwitcher } from '@/features/shell/ui/shell-ui-theme-switcher'
import { UsageCard } from '@/features/usage/ui/usage-card'

export function SettingsFeatureEntry() {
  const p = usePaper()
  const appName = Constants.expoConfig?.name ?? 'Stockpile'
  const appVersion = Constants.expoConfig?.version ?? ''

  return (
    <ShellUiPage contentClassName="gap-4">
      <Preferences />
      <ReminderCard />
      <UsageCard />
      <Receipt>
        <Label>Theme</Label>
        <ShellUiThemeSwitcher />
      </Receipt>
      <Mono style={{ color: p.mute, fontSize: 12, paddingVertical: 12, textAlign: 'center' }}>{appVersion ? `${appName} v${appVersion}` : appName}</Mono>
    </ShellUiPage>
  )
}
