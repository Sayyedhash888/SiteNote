export function roomSnapshotKey(key, roomId) {
  return typeof key === 'string' && typeof roomId === 'string' && roomId.length > 0 && key.startsWith(roomId + '/');
}
