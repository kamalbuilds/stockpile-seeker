// Test double for react-native-mmkv: one shared in-memory disk that outlives every simulated app restart.
export const disk = (globalThis.__basketDisk ??= new Map())

export function createMMKV({ id }) {
  return {
    getBoolean: (key) => disk.get(id + ':' + key),
    getString: (key) => disk.get(id + ':' + key),
    remove: (key) => disk.delete(id + ':' + key),
    set: (key, value) => void disk.set(id + ':' + key, value),
  }
}
