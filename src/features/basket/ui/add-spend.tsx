import { View } from 'react-native'

import { addEntry, addHabit } from '@/features/basket/data-access/spend-store'
import { AmountForm, type Cadence } from '@/features/basket/ui/amount-form'
import { CompanyPicker, useCatalog } from '@/features/basket/ui/company-picker'
import { useDraft } from '@/features/basket/ui/draft'
import { displayName } from '@/features/basket/ui/names'

// Pick a brand you pay for, then say how much. Habits repeat every week or month, one-offs count in this period only.
// The picked brand is kept with the typed amount, so a recreate puts both back.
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
  const catalog = useCatalog()
  const [pickedId, setPickedId, clearPicked] = useDraft('add-brand')
  const company = pickedId ? (catalog.data?.companies.find((c) => c.id === pickedId) ?? null) : null
  if (!company) return <CompanyPicker chosen={chosen} onPick={(c) => setPickedId(c.id)} />
  const name = displayName(company.id, company.name)
  return (
    <View>
      <AmountForm
        action="Add"
        cadences={cadences}
        currency={currency}
        draftKey={company.id}
        onCancel={clearPicked}
        onSave={(cents, every) => {
          const base = { amountCents: cents, assetId: company.id, image: null, name }
          if (every === 'once') addEntry(base)
          else addHabit({ ...base, every })
          clearPicked()
          onDone()
        }}
        title={`How much do you spend on ${name}?`}
      />
    </View>
  )
}
