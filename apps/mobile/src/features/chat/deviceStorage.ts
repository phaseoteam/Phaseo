import { File } from "expo-file-system";
import { attachmentFileSizes } from "./attachments";
import { chatCounts, db } from "./db";
import { buildStorageReport, storageSizes, type StorageReport } from "./storageReport";

export type { StorageReport } from "./storageReport";

function fileSize(path: string) {
  try {
    const file = new File(path.startsWith("file:") ? path : `file://${path}`);
    return file.exists ? file.size ?? 0 : 0;
  } catch {
    return 0;
  }
}

function fileSizes(path: string) {
  return { database: fileSize(path), wal: fileSize(`${path}-wal`), shm: fileSize(`${path}-shm`), attachments: attachmentFileSizes() };
}

/** The account menu needs no message or attachment counts. */
export function readStorageSummary() {
  const database = db();
  const chats = database.getFirstSync<{ chats: number }>("SELECT count(*) AS chats FROM chats")?.chats ?? 0;
  return { chats, bytes: storageSizes(fileSizes(database.databasePath)).totalBytes };
}

export function readStorageReport(): StorageReport {
  const database = db();
  return buildStorageReport(chatCounts(database), fileSizes(database.databasePath));
}
