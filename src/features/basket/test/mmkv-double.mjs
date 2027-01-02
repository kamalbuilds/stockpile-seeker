// Test double for react-native-mmkv: one shared in-memory disk that outlives every simulated app restart.
export const disk = (globalThis.__basketDisk ??= new Map())

export function createMMKV({ id }) {
  return {
    getString: (key) => disk.get(id + ':' + key),
    set: (key, value) => void disk.set(id + ':' + key, value),
    remove: (key) => void disk.delete(id + ':' + key),
  }
}
