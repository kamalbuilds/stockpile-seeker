// Renders the app's real screens in node, as text, with the buttons pressable. React Native, the router and the wallet are test doubles; the screens, stores and engine are the app's own.
// Import it before the harness: it only adds module doubles and turns .tsx into something node can read.
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const url = (source) => 'data:text/javascript,' + encodeURIComponent(source)
// Every component a screen takes from a library: it shows its children, and keeps what a press would run.
const host = `
import { createElement } from 'react'
const seen = (globalThis.__ui ??= { opened: [], pressed: [], routes: [], wallet: {} })
const box = (tag) => ({ children, style, ...p }) => createElement(tag, {}, typeof children === 'function' ? children({ pressed: false }) : children)
`
const DOUBLES = {
  'react-native': url(`${host}
export const View = box('div'), Text = box('p'), ScrollView = box('div'), KeyboardAvoidingView = box('div'), ActivityIndicator = () => null, TextInput = () => null, Image = () => null
TextInput.State = { currentlyFocusedInput: () => null }
export const Pressable = (p) => { seen.pressed.push({ disabled: !!p.disabled, label: p.accessibilityLabel, press: p.onPress }); return createElement('button', {}, typeof p.children === 'function' ? p.children({ pressed: false }) : p.children) }
export const Linking = { openSettings() {}, openURL: async (to) => void seen.opened.push(to) }
export const Platform = { OS: 'android', select: (o) => o.android ?? o.default }
export const AppState = { addEventListener: () => ({ remove() {} }) }
export const Keyboard = { addListener: () => ({ remove() {} }) }
export const Alert = { alert() {} }, Share = { share: async () => {} }
export const useWindowDimensions = () => ({ height: 800, width: 390 })`),
  'react-native-svg': url(`export default () => null\nexport const Path = () => null, G = () => null, Circle = () => null, Line = () => null, Rect = () => null, Text = () => null, Defs = () => null, LinearGradient = () => null, Stop = () => null, Polyline = () => null`),
  'expo-router': url(`const seen = (globalThis.__ui ??= { opened: [], pressed: [], routes: [], wallet: {} })\nexport const router = { navigate: (to) => seen.routes.push(to), push: (to) => seen.routes.push(to) }`),
  '@wallet-ui/react-native-kit': url(`const seen = (globalThis.__ui ??= { opened: [], pressed: [], routes: [], wallet: {} })\nexport const useMobileWallet = () => seen.wallet`),
  'expo-notifications': url(`export const AndroidImportance = {}, SchedulableTriggerInputTypes = {}\nexport const getPermissionsAsync = async () => ({ granted: false })`),
  'expo-system-ui': url(`export const setBackgroundColorAsync = async () => {}`),
  'heroui-native/utils': url(`export const cn = (...a) => a.filter((x) => typeof x === 'string').join(' ')`),
  'heroui-native/button': url(`${host}\nexport const Button = box('button')`),
  'heroui-native/card': url(`${host}\nexport const Card = box('div')`),
  'heroui-native/chip': url(`${host}\nexport const Chip = box('p')`),
  '@expo/vector-icons/Ionicons': url(`export default () => null`),
  'expo-localization': url(`export const getLocales = () => []`),
  uniwind: url(`export const useUniwind = () => ({ hasAdaptiveThemes: true, theme: 'light' })\nexport const Uniwind = {}`),
}
registerHooks({
  resolve(spec, ctx, next) {
    if (DOUBLES[spec]) return { shortCircuit: true, url: DOUBLES[spec] }
    // A double is a data: address, and its own imports are looked up from here.
    return next(spec, ctx.parentURL?.startsWith('data:') ? { ...ctx, parentURL: import.meta.url } : ctx)
  },
  load(at, ctx, next) {
    if (!/\.tsx(\?|$)/.test(at)) return next(at, ctx)
    const source = ts.transpileModule(readFileSync(fileURLToPath(at.split('?')[0]), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext, verbatimModuleSyntax: true } }).outputText
    return { format: 'module', shortCircuit: true, source }
  },
})

const { createElement } = await import('react')
const { renderToStaticMarkup } = await import('react-dom/server')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')

export const ui = (globalThis.__ui ??= { opened: [], pressed: [], routes: [], wallet: {} })
// What the screen says and the buttons on it, by their labels. data: answers already in the cache, by query key.
export function render(Component, props = {}, data = []) {
  Object.assign(ui, { opened: [], pressed: [], routes: [] })
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, staleTime: Infinity } } })
  for (const [key, value] of data) client.setQueryData(key, value)
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Component, props)))
  const text = html.replace(/<[^>]+>/g, '\n').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\n+/g, '\n').trim()
  return { buttons: ui.pressed.map((b) => b.label), press: (label) => ui.pressed.find((b) => b.label === label).press(), text }
}
