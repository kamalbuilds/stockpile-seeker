import { Keyboard, KeyboardAvoidingView, Platform, ScrollView, type ScrollViewInstance, TextInput, View } from 'react-native'
import { type PropsWithChildren, useEffect, useRef, useState } from 'react'
import { cn } from 'heroui-native/utils'

type ShellUiPageProps = PropsWithChildren<{
  centered?: boolean
  contentClassName?: string
  contentContainerClassName?: string
}>

// Taps reach buttons while a field is focused, and the keyboard never covers the field. iOS pads the page. On Android with
// edge to edge the window is not resized, so the page keeps the keyboard's height as room under its content and scrolls the
// focused field to the top, which leaves the buttons under it above the keyboard.
export function ShellUiPage({ centered, contentClassName, contentContainerClassName, children }: ShellUiPageProps) {
  const scroll = useRef<ScrollViewInstance>(null)
  const [keyboard, setKeyboard] = useState(0)
  useEffect(() => {
    if (Platform.OS !== 'android') return
    const show = Keyboard.addListener('keyboardDidShow', (e) => setKeyboard(e.endCoordinates.height))
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboard(0))
    return () => {
      show.remove()
      hide.remove()
    }
  }, [])
  useEffect(() => {
    if (!keyboard) return
    const timer = setTimeout(() => {
      const input = TextInput.State.currentlyFocusedInput()
      const inner = scroll.current?.getInnerViewRef()
      if (!input || !inner) return
      input.measureLayout(
        inner,
        (_x, y) => scroll.current?.scrollTo({ animated: true, y: Math.max(y - 24, 0) }),
        () => undefined,
      )
    }, 120)
    return () => clearTimeout(timer)
  }, [keyboard])
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1 bg-background">
      <ScrollView
        ref={scroll}
        className="flex-1 bg-background"
        contentContainerStyle={{ flexGrow: 1 }}
        contentContainerClassName={cn(
          'gap-6 px-4 py-2',
          {
            'flex-grow justify-center ': centered,
          },
          contentContainerClassName,
        )}
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
      >
        <View className={cn('gap-6', contentClassName)}>{children}</View>
        {keyboard > 0 ? <View style={{ height: keyboard }} /> : null}
      </ScrollView>
    </KeyboardAvoidingView>
  )
}
