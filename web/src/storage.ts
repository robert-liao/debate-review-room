// 檢討包的讀寫：用 File System Access API 直接讀寫本機資料夾，檔案不上傳。
// 教練意見的錄音先存進瀏覽器（IndexedDB），再寫回資料夾，關掉分頁也不會不見。

export async function readJson<T>(dir: FileSystemDirectoryHandle, name: string): Promise<T | undefined> {
  try {
    const fh = await dir.getFileHandle(name);
    return JSON.parse(await (await fh.getFile()).text()) as T;
  } catch {
    return undefined;
  }
}

export async function writeJson(dir: FileSystemDirectoryHandle, name: string, data: unknown) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(JSON.stringify(data, null, 2) + "\n");
  await w.close();
}

export async function writeBlob(dir: FileSystemDirectoryHandle, path: string, blob: Blob) {
  const parts = path.split("/");
  let d = dir;
  for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p, { create: true });
  const fh = await d.getFileHandle(parts[parts.length - 1], { create: true });
  const w = await fh.createWritable();
  await w.write(blob);
  await w.close();
}

export async function readFile(dir: FileSystemDirectoryHandle, path: string): Promise<File | undefined> {
  try {
    const parts = path.split("/");
    let d = dir;
    for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p);
    return await (await d.getFileHandle(parts[parts.length - 1])).getFile();
  } catch {
    return undefined;
  }
}

export async function removeFile(dir: FileSystemDirectoryHandle, path: string) {
  const parts = path.split("/");
  let d = dir;
  for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p);
  await d.removeEntry(parts[parts.length - 1]);
}

// ── IndexedDB 備份
const DB = "debate-review-room";
function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("backup");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function backupPut(key: string, value: unknown) {
  const d = await db();
  await new Promise<void>((resolve, reject) => {
    const tx = d.transaction("backup", "readwrite");
    tx.objectStore("backup").put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function backupDelete(key: string) {
  const d = await db();
  await new Promise<void>((resolve) => {
    const tx = d.transaction("backup", "readwrite");
    tx.objectStore("backup").delete(key);
    tx.oncomplete = () => resolve();
  });
}

export async function backupAll(): Promise<[string, unknown][]> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction("backup", "readonly");
    const store = tx.objectStore("backup");
    const keysReq = store.getAllKeys();
    const valsReq = store.getAll();
    tx.oncomplete = () => resolve(keysReq.result.map((k, i) => [String(k), valsReq.result[i]]));
    tx.onerror = () => reject(tx.error);
  });
}
