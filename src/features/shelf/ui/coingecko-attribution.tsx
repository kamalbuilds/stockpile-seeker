import { Linking, Pressable, Text } from 'react-native'

export function CoinGeckoAttribution({ what = 'Price and liquidity data' }: { what?: string }) {
  return (
    <Pressable
      accessibilityRole="link"
      className="items-center py-3"
      onPress={() => void Linking.openURL('https://www.coingecko.com/en/api?utm_source=shelf-seeker&utm_medium=referral')}
    >
      <Text className="text-xs text-neutral-500 dark:text-neutral-400">
        {what} by <Text className="font-semibold text-[#4BCC00]">CoinGecko</Text>
      </Text>
    </Pressable>
  )
}
