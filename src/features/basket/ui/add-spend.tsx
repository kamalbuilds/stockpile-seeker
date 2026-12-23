import { useState } from 'react'
import { View } from 'react-native'

import { AmountForm, type Cadence } from '@/features/basket/ui/amount-form'
import { CompanyPicker } from '@/features/basket/ui/company-picker'
import { addEntry, addHabit } from '@/features/basket/data-access/spend-store'
import type { Company } from '@/features/shelf/data-access/shelf-api'

// Pick a brand you pay for, then say how much. Habits repeat every week or month, one-offs count in this period only.
export function AddSpend({
  currency,
  cadences,
  chosen,
  onDone,
}: {
  currency: string
  cadences: Cadence[]
  chosen: string[]
  onDone: () => void
}) {
  const [company, setCompany] = useState<Company | null>(null)
  if (!company) return <CompanyPicker chosen={chosen} onPick={setCompany} />
  return (
    <View>
      <AmountForm
        action="Add"
        cadences={cadences}
        currency={currency}
        onCancel={() => setCompany(null)}
        onSave={(cents, every) => {
          const base = { amountCents: cents, assetId: company.id, image: null, name: company.name }
          if (every === 'once') addEntry(base)
          else addHabit({ ...base, every })
          setCompany(null)
          onDone()
        }}
        title={`How much do you spend on ${company.name}?`}
      />
    </View>
  )
}
